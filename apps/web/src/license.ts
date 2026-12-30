import { useQuery } from '@tanstack/react-query';
import type { LicenseFeature, LicenseInfo, User } from '@ologicdb/shared/model';
import { api } from './api';

export const useStatus = () =>
  useQuery({ queryKey: ['status'], queryFn: () => api<{ installed: boolean; user: User | null; license?: LicenseInfo }>('/status') });

/** L'interface ne fait que signaler : c'est le serveur qui refuse. */
export const useFeature = (feature: LicenseFeature) => !!useStatus().data?.license?.features.includes(feature);
