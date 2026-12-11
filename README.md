# Windowser · Windows 应用测试工作台

Windowser 是面向 Windows 10/11 x64 的桌面测试平台，基于 Electron、React、TypeScript 和 Windows UI Automation。平台直接在当前 Windows 登录会话测试已经打开的桌面应用。界面沿用 Androider 的侧栏、紫色主题、表格、配置卡片与报告抽屉。

## 功能总览

| 模块 | 主要能力 |
| --- | --- |
| 测试用例 | 导入 TXT、Markdown、DOCX、文字 PDF，使用文本模型从需求生成用例。支持新增、编辑、搜索、分页、JSON 导入、JSON 与 Markdown 导出。可执行单条或勾选的用例。Midscene 多模态执行自然语言步骤并判断预期，可查看进度、截图和 Midscene 原生 HTML 报告。 |
| 录制回放 | 在客户区预览中记录点击、长按、拖动、滚动、文本输入、控件断言和等待，可查看窗口截图与控件的 Automation ID。可编辑、更名、导入、导出或回放 YAML，支持 MinIO 备份和重试。 |
| 探索测试 | 调用 TESTAR desktop_generic 协议探索选定窗口，保留 TESTAR 原始报告、进程采样和应用程序事件。 |
| 稳定性测试 | 支持 TESTAR 探索与循环录制脚本回放，可设置时长和轮数。报告保留无响应、应用退出、Windows 应用程序事件、截图及性能采样。 |
| 性能监控 | 采集所选窗口进程的 CPU、工作集、私有内存、线程和句柄，显示曲线并导出 HTML。CPU 按逻辑处理器数量归一化。 |
| 页面对比 | 选择测试用例和已安装应用窗口，用例通过后将结束时的窗口客户区截图与 Figma 画板比较。支持差异率、SSIM、差异热力图、Windows 控件匹配、可选多模态分析和离线 HTML 报告。 |
| 安全扫描 | 可选 EXE 或 MSI，检查 Windows Authenticode 签名和 SHA-256，保留扫描记录并导出 HTML。EXE 还会检查架构、PE 节和保护标记，可勾选内置 exe-xray。MSI 以只读方式检查安装包元数据及是否包含自定义操作。 |
| 版本差异 | 普通对比识别文件摘要、架构、保护标记及 PE 节变化。深度对比调用 BinDiff 生成函数级匹配、相似度和变化报告。 |
| 安装升级 | 支持 EXE 或 MSI 安装和覆盖升级。「在线更新」可验收应用自身的更新流程，检查重启后的版本、登录状态和测试记录，可选下载中断与重试。 |
| 卸载应用 | 选择已注册的 Windows 应用，运行卸载程序并检查卸载注册表项、安装文件、服务和进程。可选检测残留主程序能否启动。支持查看历史、复检和下载 HTML 报告。 |
| 代码扫描 | 直接复用 Androider 的代码审查、安全检查和性能检查页面、GitLab 目标解析、扫描任务和 Word 报告。代码安全检查使用静态规则，性能检查使用 Semgrep 与 Ruff。 |
| 项目设置 | 复用模型、PostgreSQL、MinIO、Figma、GitLab 与扫描服务的配置流程。模型支持 OpenAI 兼容接口和 LM Studio。令牌及主要连接密钥通过 Electron 的 Windows 凭据加密存储。 |
| 数据与报告 | 用例与最近报告可使用本机文件工作空间或 PostgreSQL。录制、运行记录、EXE 检查和页面对比存放在本机数据目录。 |

## 安装与启动

使用 Node.js 24 x64 和 npm 在项目目录执行。

```powershell
npm install
node node_modules/electron/install.js
npm start
```

使用 `npm run typecheck` 检查类型，使用 `npm run build` 构建。使用 `npm run pack` 生成 NSIS 安装包，输出目录为 `release/`。本机 PostgreSQL、MinIO 和扫描服务的自动部署需要运行中的 Docker Desktop Linux 容器引擎。已有的服务可从对应配置页面连接。使用 PostgreSQL 时请为 Windowser 选择独立的工作空间数据库，项目自带 `database/init.sql`。

## 快速开始

1. 启动被测 Windows 应用，在对应测试页面选择窗口。应用刚启动或重启时，点击窗口列表旁的「刷新」。
2. 打开「测试用例」，新增用例或导入需求生成用例。点击用例行的「执行」或勾选用例后点击「执行选中」，再选择目标窗口。「查看进度」显示执行日志，结束后可打开报告。「执行设置」可调整单条超时和用例失败后是否继续执行。
3. 在「录制回放」直接操作窗口预览。结束录制后命名并保存脚本，或把现有 YAML 导入工作区。需要循环回放时，在「稳定性测试」选择该脚本。
4. 在「项目设置 → Figma 连接配置」保存具备 `file_content:read` 权限且能访问目标文件的个人访问令牌。打开应用，在「页面对比」填入带 `node-id` 的画板链接，选择能将窗口导航到目标页面的测试用例和应用窗口。用例失败时保留可用的截图和错误详情。对比历史与报告会显示所用的测试用例。勾选多模态分析会将设计图和窗口截图发送给已配置的模型端点。
5. 使用代码扫描时，先在「GitLab 配置」「扫描服务配置」和「模型配置」中完成连接。进入三个扫描页面之一选择 GitLab 合并请求、分支或提交目标，启动异步任务并下载 Word 报告。

## 卸载应用

1. 从左侧进入「卸载应用」，选择本机应用并点击「卸载并检查」。确认后按应用原有卸载程序的提示操作。
2. Windowser 以卸载登记的注册表项、安装位置和主程序路径为检查范围。应用关联的 Windows 服务通过服务可执行文件或服务 DLL 的路径识别，进程按可读取的可执行文件路径匹配。报告列出残留明细和无法确认的项目。
3. 可选勾选「尝试启动仍存在的主程序」。检查在卸载后采集残留证据，再尝试打开已核对的残留主程序。启动探测可能让残留应用再次运行。
4. 在「卸载报告」查看结果并下载 HTML。遇到卸载程序要求重启或退出时仍有残留，可在处理完成后点击「重新检查」。复检沿用本次卸载前的检查范围。报告保存在本机数据目录的 `uninstall-reports/`。

## 在线更新验收

1. 打开被测应用的旧版，使用测试账号登录并准备一条名称唯一的测试记录。将窗口切换到可看到账号和该条记录的界面。
2. 在「录制回放」保存或导入触发应用内更新的 YAML 脚本。脚本从上述界面开始，完成检查更新、下载和安装所需的操作。如果更新会立即关闭旧版窗口，最后一步使用触发关闭的操作。需要读取控件名称或 Automation ID 时，可用「查看窗口和控件」。
3. 在「安装升级 → 在线更新 → 配置验收」选择旧版窗口和更新脚本。填写旧版、预期新版、登录状态控件和测试记录控件。版本可检查 EXE 文件版本，也可检查准确的界面版本控件名称。登录和记录检查使用启动后可见的控件。
4. 开始验收后，Windowser 先核对旧版和数据，再执行更新脚本，等待旧进程退出和新版窗口出现。新版 EXE 路径变更时，填写新版路径。若应用更新后需要手动启动，在等待期间打开新版即可。窗口标题关键字可帮助定位新版主窗口。
5. 可选勾选「同时验收下载中断和重试」，填写仅在下载进行时出现的控件。检测到该控件后，Windowser 向旧版窗口发送正常关闭请求，重启并检查旧版，然后重新执行更新脚本。如果完整脚本会等待下载结束，可另外选择一个只启动下载的首次下载脚本。

在线更新卡片显示每项检查的结果，结束后可导出 HTML 报告。停止验收会终止 Windowser 的后续操作，应用已启动的下载或安装仍由应用处理。验收记录保存在本机数据目录的 `online-updates/`。

## 测试脚本示例

在「录制回放」选中目标窗口后，点击「查看窗口和控件」可查看控件名称和 Automation ID。下面的脚本点击「保存」并等待「保存成功」出现在界面。操作步骤可直接使用这段 YAML，预期结果可填写 `确认：保存成功`。

```yaml
version: 1
steps:
  - kind: invoke
    text: 保存
  - kind: wait
    ms: 1000
  - kind: assert
    text: 保存成功
```

`invoke` / `assert` 使用完整的控件名称或 Automation ID。`text` 设置支持 ValuePattern 的编辑控件。可通过 selector 指定控件名称或 Automation ID，也可使用目标窗口内已聚焦的输入框。点击、长按、拖动和滚动使用客户区归一化坐标，范围为 0–1。批量执行按顺序共享同一 Windows 窗口，请在步骤中安排各用例所需的初始状态。自然语言用例优先通过 Midscene 使用配置的多模态模型，截图和动作限定在选定窗口的客户区。仅配置文本模型时可生成 UI Automation 操作计划。录制回放使用 Windows 窗口驱动执行保存的确定性 YAML。

## EXE 与 MSI 安全扫描

在「安全扫描」点「选择可执行程序」，选择 EXE 或 MSI。选择 EXE 前可勾选「同时运行 exe-xray 静态检查」，补充结果会写进同一份报告。MSI 检查读取安装包本身的签名、摘要、产品信息和自定义操作的存在情况，整个过程为只读。 [exe-xray 项目](https://github.com/wc985732-lang/exe-xray)

首次构建 Windows x64 安装包需要 Windows x64 Python 3.13。构建脚本支持通过 `WINDOWSER_BUILD_PYTHON` 指定 `python.exe` 的完整路径。 `npm run pack` 会用 PyInstaller 目录模式构建并验证内置工具，然后随安装包交付 Python 运行时及许可证。仅开发运行时可用 `npm run build:exe-xray` 单独生成这个目录。

## 可选工具

- **TESTAR**。安装 Windows 发行版并配置其 Java 环境，在探索测试或稳定性测试中选择发行目录内的 TESTAR 批处理入口。先打开目标应用，确保窗口标题唯一。Windowser 调用 desktop_generic 协议并将原始报告保存到本次运行的 testar 目录。可从「TESTAR 原始报告」打开证据目录。用户可在 TESTAR 的 desktop_generic 协议配置中设置操作过滤和判定规则。 [TESTAR](https://github.com/TESTARtool/TESTAR_dev)
- **BinDiff**。在「版本差异 → 深度对比」选择 BinDiff CLI。可直接比较两份 BinExport 文件。比较原始 EXE 时再选择 Ghidra 的 analyzeHeadless，并为该 Ghidra 版本安装并启用 BinExport 扩展。报告提供匹配项预览和原始 BinDiff 数据库下载。 [BinDiff](https://github.com/google/bindiff) · [BinExport](https://github.com/google/binexport)
- **Midscene**。在模型配置中填写支持界面定位的 OpenAI 兼容多模态端点，例如 Qwen3-VL、GLM-V 或 GPT-5。Midscene 原生回放报告从单条或批量用例的 HTML 概要打开。使用网络模型时，目标窗口截图可能发送到已配置的端点。 [Midscene 桌面 SDK](https://www.midscenejs.com/sdk/desktop)

## 运行数据与适用范围

- 默认数据目录为 `%APPDATA%\Windowser`。侧栏底部的「打开数据目录」可直接查看。可使用 `WINDOWSER_DATA_DIR` 指定独立的开发或测试工作空间。
- 本地用例和最近报告索引位于 `workspace.json`。录制脚本、运行证据、PE 扫描和视觉对比分别存放在 `windows-scripts/`、`windows-jobs/`、`binaries/` 和 `visual-comparisons/`。
- 截图和坐标操作需在交互式 Windows 桌面中执行，目标窗口应完整可见，且工作台须具备相同的访问权限。控件级操作取决于目标程序提供的 UI Automation 模式。遇到自绘控件时可用坐标操作，控件断言仍需可访问的名称或 Automation ID。
- 进程采样绑定到所选窗口对应的 PID。应用重启后请刷新窗口并选择新实例。多进程应用的其他进程暂不计入该窗口的指标。
- 安装、覆盖升级和卸载由应用自己的安装程序处理。应用数据保留和重启要求以安装程序为准。



