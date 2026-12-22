export interface UpdateState {
  version: string;
  status: 'disabled' | 'idle' | 'checking' | 'available' | 'confirming' | 'downloading' | 'preparing' | 'installing' | 'error';
  latestVersion?: string;
  progress?: DownloadProgress;
  message?: string;
}

export interface DownloadProgress {
  received: number;
  total?: number;
  complete?: boolean;
}
