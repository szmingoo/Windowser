export interface MinioConfig {
  endpoint: string;
  bucket: string;
  prefix: string;
  accessKey: string;
  secretKey: string;
}

export interface MinioState {
  config: MinioConfig;
  hasSecret: boolean;
  warning?: string;
}
