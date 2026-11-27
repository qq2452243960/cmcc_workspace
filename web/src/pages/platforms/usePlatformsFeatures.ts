import { useCallback, useMemo, useRef, useState } from 'react';
import {
  deletePlatform,
  fetchPlatforms,
  saveFeatureOrder,
  toggleFeatureEnabled,
  uploadActivityPackage,
} from '../../api/platforms';
import type { PlatformItem } from '../../api/platforms';
import { fetchFeatures } from '../../api/shell';
import { WORKSPACE_EVENTS } from '../../core/events';
import { useRefreshQueue } from '../../shell/hooks/useRefreshQueue';

export interface PlatformFeedback {
  type: 'success' | 'error' | 'warning';
  text: string;
}

export interface PackageFeedback {
  type: 'success' | 'error' | 'info';
  text: string;
}

export function usePlatformsFeatures() {
  const [rows, setRows] = useState<PlatformItem[]>([]);
  const [defaultOrder, setDefaultOrder] = useState<string[]>([]);
  const [featuresLoading, setFeaturesLoading] = useState(true);
  const [featuresWorking, setFeaturesWorking] = useState(false);
  const [platformFeedback, setPlatformFeedback] = useState<PlatformFeedback | null>(null);
  const [packageFeedback, setPackageFeedback] = useState<PackageFeedback | null>(null);
  const [packageSignature, setPackageSignature] = useState('');
  const packageSignatureRef = useRef('');
  packageSignatureRef.current = packageSignature;
  const [deleteTarget, setDeleteTarget] = useState<PlatformItem | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteError, setDeleteError] = useState('');

  const featuresWorkingRef = useRef(false);

  const setFeaturesWorkingSync = useCallback((value: boolean) => {
    featuresWorkingRef.current = value;
    setFeaturesWorking(value);
  }, []);

  const refreshPlatforms = useRefreshQueue(async () => {
    if (featuresWorkingRef.current) return;
    try {
      const [platRes, featRes] = await Promise.all([fetchPlatforms(), fetchFeatures()]);
      if (featuresWorkingRef.current) return;
      const order =
        featRes.default_order
        ?? featRes.features.filter((row) => row.state !== 'deleted').map((row) => row.id);
      setDefaultOrder(order);
      const byId = new Map(platRes.platforms.map((row) => [row.id, row]));
      const merged: PlatformItem[] = [
        ...featRes.features.map((feat) => ({
          id: feat.id,
          title: feat.title,
          home: feat.home,
          navigation: feat.navigation,
          temporary: feat.temporary,
          can_delete: feat.can_delete,
          state: feat.state ?? 'running',
          active: feat.active,
          enabled: feat.enabled,
          end_at: feat.end_at,
          server_time: feat.server_time ?? undefined,
          ...(byId.get(feat.id) ?? {}),
        })),
        ...platRes.platforms.filter(
          (plat) => !featRes.features.some((feat) => feat.id === plat.id),
        ),
      ].filter((item) => item.state !== 'deleted' || item.removal_pending);
      setRows(merged);
      if (platRes.warning) {
        setPlatformFeedback({ type: 'warning', text: platRes.warning });
      }
    } catch (error) {
      setPlatformFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : '暂时无法读取功能状态。',
      });
    } finally {
      setFeaturesLoading(false);
    }
  });

  const sortableIds = useMemo(
    () =>
      rows
        .filter((item) => defaultOrder.includes(item.id) && item.state !== 'deleted')
        .map((item) => item.id),
    [rows, defaultOrder],
  );

  const isDefaultOrder =
    sortableIds.length === defaultOrder.length
    && sortableIds.every((id, idx) => id === defaultOrder[idx]);

  const activePlatformCount = useMemo(
    () => rows.filter((r) => r.state !== 'deleted').length,
    [rows],
  );

  const enabledPlatformCount = useMemo(
    () => rows.filter((r) => r.state === 'running' && r.enabled !== false).length,
    [rows],
  );

  const handleSaveOrder = useCallback(
    async (ids: string[]) => {
      if (featuresWorkingRef.current) return;
      setFeaturesWorkingSync(true);
      try {
        const res = await saveFeatureOrder(ids);
        setPlatformFeedback({ type: 'success', text: res.message || '功能顺序已保存。' });
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.featuresChanged));
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.platformsChanged));
      } catch (error) {
        setPlatformFeedback({
          type: 'error',
          text: error instanceof Error ? error.message : '排序保存失败。',
        });
      } finally {
        setFeaturesWorkingSync(false);
        await refreshPlatforms();
      }
    },
    [refreshPlatforms, setFeaturesWorkingSync],
  );

  const handleToggleFeature = useCallback(
    async (record: PlatformItem, enabled: boolean) => {
      if (featuresWorkingRef.current) return;
      setFeaturesWorkingSync(true);
      try {
        const res = await toggleFeatureEnabled(record.id, enabled);
        setPlatformFeedback({ type: 'success', text: res.message || '开关已更新。' });
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.featuresChanged));
        window.dispatchEvent(new Event(WORKSPACE_EVENTS.platformsChanged));
      } catch (error) {
        setPlatformFeedback({
          type: 'error',
          text: error instanceof Error ? error.message : '开关保存失败。',
        });
      } finally {
        setFeaturesWorkingSync(false);
        await refreshPlatforms();
      }
    },
    [refreshPlatforms, setFeaturesWorkingSync],
  );

  const handleImportPackage = useCallback(
    async (file: File) => {
      if (featuresWorkingRef.current) return;
      const signature = packageSignatureRef.current.trim();
      const signatureNotice = signature
        ? '本次导入将附带您填写的 Ed25519 签名（X-Package-Signature）进行验签。'
        : '当前未填写 Ed25519 签名（默认会拒绝未签名活动包，仅在显式开启本地开发调试模式时允许未签名第三方包）。';
      if (
        !window.confirm(
          `确定导入活动包「${file.name}」？\n\n安全提示：活动包将在工具台主 Python 进程内直接加载执行（高信任边界，非沙箱隔离），请仅导入受信任官方渠道文件。${signatureNotice}`,
        )
      ) {
        return;
      }
      setFeaturesWorkingSync(true);
      setPackageFeedback({ type: 'info', text: '正在校验并导入活动包…' });
      try {
        const res = await uploadActivityPackage(file, signature || undefined);
        packageSignatureRef.current = '';
        setPackageSignature('');
        setPackageFeedback({ type: 'success', text: res.message });
      } catch (error) {
        setPackageFeedback({
          type: 'error',
          text: error instanceof Error ? error.message : '活动包导入失败。',
        });
      } finally {
        setFeaturesWorkingSync(false);
        await refreshPlatforms();
      }
    },
    [refreshPlatforms, setFeaturesWorkingSync],
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget || deleteConfirmText !== deleteTarget.id || featuresWorkingRef.current) return;
    setFeaturesWorkingSync(true);
    setDeleteError('');
    try {
      const res = await deletePlatform(deleteTarget.id, deleteConfirmText);
      setDeleteTarget(null);
      setDeleteConfirmText('');
      setPlatformFeedback({ type: 'success', text: res.message });
      window.dispatchEvent(new Event(WORKSPACE_EVENTS.platformsChanged));
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : '活动移除未完成。');
    } finally {
      setFeaturesWorkingSync(false);
      await refreshPlatforms();
    }
  }, [deleteTarget, deleteConfirmText, refreshPlatforms, setFeaturesWorkingSync]);

  const openDeleteModal = useCallback((record: PlatformItem) => {
    setDeleteTarget(record);
    setDeleteConfirmText('');
    setDeleteError('');
  }, []);

  const closeDeleteModal = useCallback(() => {
    if (!featuresWorkingRef.current) {
      setDeleteTarget(null);
    }
  }, []);

  return {
    rows,
    defaultOrder,
    featuresLoading,
    featuresWorking,
    platformFeedback,
    packageFeedback,
    packageSignature,
    setPackageSignature,
    deleteTarget,
    deleteConfirmText,
    setDeleteConfirmText,
    deleteError,
    sortableIds,
    isDefaultOrder,
    activePlatformCount,
    enabledPlatformCount,
    refreshPlatforms,
    handleSaveOrder,
    handleToggleFeature,
    handleImportPackage,
    handleConfirmDelete,
    openDeleteModal,
    closeDeleteModal,
  };
}

export type PlatformsFeaturesState = ReturnType<typeof usePlatformsFeatures>;
