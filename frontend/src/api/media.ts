import { request } from './client';
import { getServerUrl } from '@/store/prefs';

export interface UploadedMedia {
  id: string;
  content_type: 'image/jpeg' | 'image/png' | 'image/webp';
  size: number;
}

export interface MediaFile {
  uri: string;
  name: string;
  type: string;
  /** Web picker file/blob; native clients use uri/name/type. */
  file?: Blob;
}

/** Upload a private tenant-scoped image to the Worker R2 binding. */
export async function uploadPrivateMedia(file: MediaFile): Promise<UploadedMedia> {
  const form = new FormData();
  if (file.file) form.append('file', file.file, file.name);
  else form.append('file', { uri: file.uri, name: file.name, type: file.type } as any);
  return request<UploadedMedia>('POST', '/media/upload', { form, timeoutMs: 60_000 });
}

/** Authenticated media endpoint; callers must attach the current bearer token when displaying it. */
export function privateMediaUrl(id: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Invalid media identifier');
  }
  return `${getServerUrl()}/media/${encodeURIComponent(id)}`;
}

export const mediaApi = {
  upload: uploadPrivateMedia,
  url: privateMediaUrl,
};
