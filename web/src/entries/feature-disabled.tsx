import { Button, Result, Space } from 'antd';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { getPageContext } from '../core/meta';
import { WorkspaceProviders } from '../core/providers';
import { WorkspaceShell } from '../shell/WorkspaceShell';

function FeatureDisabledPage() {
  const ctx = getPageContext();
  const title = typeof ctx.featureTitle === 'string' && ctx.featureTitle ? ctx.featureTitle : '该功能';
  return (
    <WorkspaceShell title={`${title}已关闭`}>
      <Result
        status="warning"
        title={`${title}已关闭`}
        subTitle="后台任务与业务请求已暂停，原配置和历史记录保留。可随时前往平台管理重新开启。"
        extra={
          <Space>
            <Button type="primary" href="/platforms#feature-settings">
              前往平台管理开启
            </Button>
            <Button href="/">返回工作台</Button>
          </Space>
        }
      />
    </WorkspaceShell>
  );
}

const root = document.getElementById('workspace-root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <WorkspaceProviders>
        <FeatureDisabledPage />
      </WorkspaceProviders>
    </StrictMode>,
  );
}
