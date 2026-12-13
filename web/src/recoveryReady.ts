import { useEffect, useState } from 'react';
import { backupSettings, hasRecoveryBackup } from './automaticBackup';
import type { WebCrypto } from './crypto';
import { observeDestination } from './backupDestination';
export function useBackupSetupReady(uid: string | undefined, engine: WebCrypto | null) {
  const [status, setStatus] = useState<{ uid: string; key: string; local: boolean | null; shared: boolean | null } | null>(null);
  useEffect(() => {
    if (!uid || !engine) return;
    let alive = true, generation = 0;
    const update = (value: Partial<{ local: boolean; shared: boolean }>) => {
      if (!alive) return;
      setStatus(previous => ({ uid, key: engine.fingerprint().key, local: null, shared: null, ...(previous?.uid === uid && previous.key === engine.fingerprint().key ? previous : {}), ...value }));
    };
    const refresh = () => {
      const token = ++generation;
      void backupSettings(uid).then(settings => { if (alive && generation === token) update({ local: hasRecoveryBackup(settings, engine) }); })
        .catch(() => { if (alive && generation === token) update({ local: false }); });
    };
    const unsubscribe = observeDestination(uid, destination => update({ shared: !!(destination?.email && destination.accountId && destination.setupComplete !== false) }), () => update({ shared: false }));
    refresh(); window.addEventListener('rinowa-backup-settings', refresh);
    return () => { alive = false; unsubscribe(); window.removeEventListener('rinowa-backup-settings', refresh); };
  }, [uid, engine]);
  if (!uid || !engine || status?.uid !== uid || status.key !== engine.fingerprint().key) return null;
  return status.local || status.shared ? true : status.local === null || status.shared === null ? null : false;
}
