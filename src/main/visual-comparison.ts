import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import type { ModelConfig, Run, TestCase, VisualComparison as Record, VisualImage, VisualAnalysisResult } from '../shared/types';
import type { DesktopWindow } from '../shared/windows';
import { legacyPixelWarning } from '../shared/visual-comparison';
import { redact } from './domain';
import { atomicWrite } from './atomic-write';
import type { Desktop } from './desktop';
import type { CaseExecutionOptions } from './desktop-jobs';
import { comparePixels, compareViews, compareWithModel, mergeReport, type DesignInfo, type ViewInfo } from './visual-analysis';
import { renderVisualReport } from './visual-report';

const activeStatuses = new Set<Record['status']>(['design', 'running', 'comparing']);
const imageNames: VisualImage[] = ['design', 'screenshot', 'difference', 'heatmap'];

type Active = { record: Record; abort: AbortController; done?: Promise<void> };
type ExecuteCase = (options: CaseExecutionOptions) => { run: Run; done: Promise<void> };
export type DesignProvider = {
  source: 'figma';
  link: string;
  secrets?: string[];
  load: (signal: AbortSignal) => Promise<{ png: Buffer; info: DesignInfo }>;
};

export class VisualComparisons {
  private directory: string;
  private records = new Map<string, Record>();
  private active?: Active;
  get activeId() { return this.active?.record.id; }

  constructor(dataPath: string, private desktop: Desktop, private dependencies: {
    model: () => ModelConfig;
  }) {
    this.directory = path.join(dataPath, 'visual-comparisons');
    fs.mkdirSync(this.directory, { recursive: true });
    for (const entry of fs.readdirSync(this.directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f\d-]{36}$/.test(entry.name)) continue;
      try {
        const record = JSON.parse(fs.readFileSync(path.join(this.directory, entry.name, 'comparison.json'), 'utf8')) as Record;
        if (record.id !== entry.name) continue;
        if (activeStatuses.has(record.status)) {
          record.status = 'stopped';
          if (record.caseStatus === 'pending') record.caseStatus = 'skipped';
          if (record.caseStatus === 'running') record.caseStatus = 'cancelled';
          if (record.modelStatus === 'pending') record.modelStatus = 'skipped';
          record.finishedAt = new Date().toISOString();
          record.error = '上次对比因工作台退出而中断。';
          this.save(record);
        }
        this.records.set(record.id, record);
      } catch { /* Other comparisons remain available if one record is unreadable. */ }
    }
  }
  list() { return [...this.records.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)); }

  private save(record: Record) {
    const file = path.join(this.directory, record.id, 'comparison.json');
    atomicWrite(file, JSON.stringify(record));
  }

  start(provider: DesignProvider, target: DesktopWindow, testCase: TestCase, useModel: boolean, execute: ExecuteCase) {
    if (this.active) throw new Error('已有页面对比正在运行。');
    const record: Record = {
      id: randomUUID(), figmaUrl: provider.link, windowTitle: target.title, caseId: testCase.id, caseName: testCase.name, caseStatus: 'pending',
      processId: target.pid, executable: path.basename(target.path), status: 'design', startedAt: new Date().toISOString()
    };
    fs.mkdirSync(path.join(this.directory, record.id));
    this.save(record);
    this.records.set(record.id, record);
    const active: Active = { record, abort: new AbortController() };
    this.active = active;
    active.done = this.compare(active, provider, target, useModel, execute);
    return { ...record };
  }

  private async compare(active: Active, provider: DesignProvider, target: DesktopWindow, useModel: boolean, execute: ExecuteCase) {
    const { record, abort } = active;
    const directory = path.join(this.directory, record.id);
    try {
      const { png: design, info: designInfo } = await provider.load(abort.signal);
      await fs.promises.writeFile(path.join(directory, 'design.png'), design);
      abort.signal.throwIfAborted();

      let screenshot: Buffer | undefined;
      const view: ViewInfo = { nodes: [] };
      const execution = execute({ signal: abort.signal, onScreenshot: async (png, result, signal) => {
        screenshot = png;
        if (result.status !== 'passed') return;
        // Read controls before another test can use this window.
        const controls = await this.desktop.inspect(target, signal).catch(() => []);
        view.nodes = controls.map(({ name, id, ...item }) => ({ ...item, id: Number(id), text: name }));
      } });
      record.runId = execution.run.id;
      record.status = 'running';
      record.caseStatus = 'running';
      await execution.done;
      const caseResult = execution.run.results[0];
      record.caseStatus = caseResult.status;
      if (execution.run.status === 'cancelled') {
        if (record.caseStatus !== 'passed' && record.caseStatus !== 'failed') record.caseStatus = 'cancelled';
        record.status = 'stopped';
        return;
      }
      abort.signal.throwIfAborted();
      if (screenshot) await fs.promises.writeFile(path.join(directory, 'screenshot.png'), screenshot);
      if (caseResult.status !== 'passed' || execution.run.status === 'failed') {
        const reason = caseResult.error || execution.run.error;
        throw new Error('用例未通过，已跳过差异评分。' + (reason ? ' ' + reason : ''));
      }
      if (!screenshot) throw new Error('用例已通过，但未获取到结束时的窗口截图。');
      record.status = 'comparing';
      const { image, ...pixel } = await comparePixels(design, screenshot, designInfo);
      if (image) await fs.promises.writeFile(path.join(directory, 'heatmap.png'), image);
      record.differencePercent = pixel.diffPercent ?? undefined;
      record.designSize = pixel.designSize;
      record.screenshotSize = pixel.screenshotSize;
      const viewComparison = compareViews(designInfo, view, pixel.alignment);
      const summarize = (visual?: Awaited<ReturnType<typeof compareWithModel>>, modelName?: string): VisualAnalysisResult => {
        const analysis = mergeReport(visual, viewComparison, viewComparison.measurements, pixel, modelName);
        if (designInfo.truncated) analysis.warnings.push('设计节点超过 600 个，本次仅分析前 600 个节点。');
        return { ...analysis, designName: designInfo.name, designSize: pixel.designSize, screenshotSize: pixel.screenshotSize };
      };
      record.result = summarize();
      record.modelStatus = useModel ? 'pending' : 'skipped';
      this.save(record);
      abort.signal.throwIfAborted();
      if (useModel) {
        let model: ModelConfig | undefined;
        try {
          model = this.dependencies.model();
          const modelName = model.model;
          const visual = await compareWithModel(design, screenshot, designInfo, view, viewComparison.measurements, model, modelName, abort.signal);
          abort.signal.throwIfAborted();
          record.result = summarize(visual, modelName);
          record.modelStatus = 'completed';
        } catch (cause) {
          abort.signal.throwIfAborted();
          record.modelStatus = 'failed';
          record.modelError = redact(cause instanceof Error ? cause.message : String(cause), [...(provider.secrets || []), model?.apiKey || '']);
        }
      }
      record.status = 'completed';
    } catch (cause) {
      record.status = abort.signal.aborted ? 'stopped' : 'failed';
      if (record.caseStatus === 'pending') record.caseStatus = 'skipped';
      if (record.caseStatus === 'running') record.caseStatus = abort.signal.aborted ? 'cancelled' : 'failed';
      if (record.modelStatus === 'pending') record.modelStatus = 'skipped';
      if (!abort.signal.aborted) record.error = redact(cause instanceof Error ? cause.message : String(cause), provider.secrets || []);
    } finally {
      record.finishedAt = new Date().toISOString();
      if (record.result || record.status === 'failed') {
        try { await this.reportFile(record.id); record.reportReady = true; }
        catch { record.error ||= '报告文件写入失败，可从历史记录重新下载。'; }
      }
      try { this.save(record); }
      catch { record.error ||= '对比结果的记录写入失败。'; }
      this.active = undefined;
    }
  }

  async stop(id: string) {
    const active = this.active;
    if (active?.record.id !== id) return;
    active.abort.abort();
    await active.done;
  }

  async image(id: string, name: VisualImage) {
    const record = this.records.get(id);
    if (!record || !imageNames.includes(name)) throw new Error('找不到指定的对比图片。');
    if ((name === 'difference' || name === 'heatmap') && legacyPixelWarning(record)) return null;
    const file = path.join(this.directory, id, name + '.png');
    if (!fs.existsSync(file)) return null;
    const preview = await sharp(file).resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    return 'data:image/png;base64,' + preview.toString('base64');
  }

  async reportFile(id: string) {
    const record = this.records.get(id);
    if (!record) throw new Error('找不到指定的对比记录。');
    if (activeStatuses.has(record.status)) throw new Error('请等待对比结束后再下载报告。');
    const directory = path.join(this.directory, id);
    const originalsOnly = Boolean(legacyPixelWarning(record));
    const originalReport = path.join(directory, record.status === 'failed' ? 'failed-report.html' : 'report.html');
    const file = originalsOnly ? path.join(directory, 'report-originals.html') : originalReport;
    if (fs.existsSync(file)) return file;
    if (!record.result && record.status !== 'failed' && !fs.existsSync(originalReport)) throw new Error('该对比记录暂无可下载的结果。');

    const readImage = async (name: VisualImage) => {
      try { return await fs.promises.readFile(path.join(directory, name + '.png')); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    };
    const [designPng, screenshotPng, diffPng, heatmapPng] = await Promise.all([
      readImage('design'), readImage('screenshot'),
      originalsOnly ? undefined : readImage('difference'), originalsOnly ? undefined : readImage('heatmap')
    ]);
    atomicWrite(file, renderVisualReport({ record, report: record.result, designPng, screenshotPng, diffPng, heatmapPng }));
    return file;
  }
}



