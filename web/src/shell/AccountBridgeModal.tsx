import { Modal } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AccountPublic } from '../api/types';
import { AccountManagerCore } from '../components/AccountManagerCore';
import {
  WORKSPACE_EVENTS,
  ensureAccountsBroadcast,
  publishAccountsChanged,
} from './events';
import type { OpenAccountManagerDetail } from './events';

interface SharedReloginPending {
  id: string;
  resolve: (account: AccountPublic | null) => void;
}

export interface AccountBridgeController {
  open: (detail?: OpenAccountManagerDetail) => void;
  requestSharedRelogin: (id: string) => Promise<AccountPublic | null>;
}

let activeController: AccountBridgeController | null = null;

export function getAccountBridgeController(): AccountBridgeController | null {
  return activeController;
}

export function AccountBridgeModal() {
  const [open, setOpen] = useState(false);
  const [reloginRequest, setReloginRequest] = useState<{ id: string; seq: number } | null>(null);
  const [focusRequest, setFocusRequest] = useState<{
    id: string;
    message?: string;
    seq: number;
  } | null>(null);

  const seqRef = useRef(0);
  const pendingReloginRef = useRef<SharedReloginPending | null>(null);

  const finishSharedRelogin = useCallback((account: AccountPublic | null = null) => {
    const pending = pendingReloginRef.current;
    if (!pending) return;
    if (account && pending.id !== account.id) return;
    pendingReloginRef.current = null;
    if (account) {
      setOpen(false);
    }
    pending.resolve(account);
  }, []);

  const openModal = useCallback((detail: OpenAccountManagerDetail = {}) => {
    const nextSeq = ++seqRef.current;
    if (detail.reloginId) {
      setFocusRequest(null);
      setReloginRequest({ id: detail.reloginId, seq: nextSeq });
    } else if (detail.loginId) {
      setReloginRequest(null);
      setFocusRequest({ id: detail.loginId, message: detail.message, seq: nextSeq });
    } else {
      setReloginRequest(null);
      setFocusRequest(null);
    }
    setOpen(true);
  }, []);

  const requestRelogin = useCallback(
    (id: string): Promise<AccountPublic | null> =>
      new Promise((resolve) => {
        finishSharedRelogin(null);
        pendingReloginRef.current = { id, resolve };
        openModal({ reloginId: id });
      }),
    [finishSharedRelogin, openModal],
  );

  const handleClose = useCallback(() => {
    setOpen(false);
    finishSharedRelogin(null);
    window.dispatchEvent(new Event(WORKSPACE_EVENTS.accountsChanged));
  }, [finishSharedRelogin]);

  useEffect(() => {
    ensureAccountsBroadcast();
    const controller: AccountBridgeController = {
      open: openModal,
      requestSharedRelogin: requestRelogin,
    };
    activeController = controller;
    window.__LINGXI_ACCOUNT_BRIDGE_MOUNTED__ = true;
    window.requestSharedRelogin = requestRelogin;

    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const trigger = target?.closest<HTMLElement>('[data-account-window]');
      if (!trigger) return;
      event.preventDefault();
      openModal({ reloginId: trigger.dataset.accountRelogin });
    };

    const onOpenEvent = (event: Event) => {
      const detail = (event as CustomEvent<OpenAccountManagerDetail>).detail ?? {};
      openModal(detail);
    };

    document.addEventListener('click', onClick);
    window.addEventListener(WORKSPACE_EVENTS.openAccountManager, onOpenEvent);
    return () => {
      if (activeController === controller) {
        activeController = null;
      }
      window.__LINGXI_ACCOUNT_BRIDGE_MOUNTED__ = false;
      document.removeEventListener('click', onClick);
      window.removeEventListener(WORKSPACE_EVENTS.openAccountManager, onOpenEvent);
    };
  }, [openModal, requestRelogin]);

  const handleLoginSuccess = useCallback(
    (account: AccountPublic) => {
      finishSharedRelogin(account);
      publishAccountsChanged();
    },
    [finishSharedRelogin],
  );

  const handleReloginCancel = useCallback(
    (id: string) => {
      if (pendingReloginRef.current?.id === id) {
        handleClose();
      }
    },
    [handleClose],
  );

  return (
    <Modal
      open={open}
      title="共享账号管理"
      width="min(1160px, calc(100vw - 24px))"
      footer={null}
      onCancel={handleClose}
      mask={{ closable: true }}
      focusable={{ trap: true, focusTriggerAfterClose: true }}
      styles={{ body: { paddingTop: 8 } }}
    >
      <AccountManagerCore
        embedded
        visible={open}
        reloginRequest={reloginRequest}
        focusRequest={focusRequest}
        onLoginSuccess={handleLoginSuccess}
        onReloginCancel={handleReloginCancel}
      />
    </Modal>
  );
}
