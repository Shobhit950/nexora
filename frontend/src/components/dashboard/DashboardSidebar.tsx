import { Cable, Hexagon, History, LayoutDashboard, PanelLeftClose, PanelLeftOpen, Settings, Workflow, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import type { User } from '../../auth/api';
import { DashboardAvatar } from './DashboardAvatar';

type SidebarProps = ({ user: User; demoNavigation?: never } | { user?: never; demoNavigation: ReactNode }) & {
  collapsed?: boolean;
  onToggle?: () => void;
  onClose?: () => void;
};

export function DashboardSidebar({ user, demoNavigation, collapsed = false, onToggle, onClose }: SidebarProps) {
  return (
    <div className="dashboard-sidebar-content" data-compact={collapsed}>
      <div className="dashboard-brand-row">
        <div className="wordmark dashboard-brand">
          <span className="brand-mark" aria-hidden="true">
            <Hexagon size={22} strokeWidth={2.5} />
            <Workflow size={12} strokeWidth={2.5} />
          </span>
          <span className="dashboard-brand-name">Nexora<span className="dashboard-brand-dot" aria-hidden="true">.</span></span>
        </div>
        {onToggle && (
          <button
            className="dashboard-icon-button dashboard-collapse"
            type="button"
            onClick={onToggle}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          </button>
        )}
        {onClose && (
          <button className="dashboard-icon-button" type="button" aria-label="Close navigation" onClick={onClose}>
            <X size={20} />
          </button>
        )}
      </div>

      {demoNavigation ?? <nav className="dashboard-nav" aria-label="Workspace">
        <NavLink
          to="/dashboard"
          end
          onClick={onClose}
          className="dashboard-nav-item"
          aria-label="Dashboard"
        >
          <LayoutDashboard size={19} aria-hidden="true" />
          <span className="dashboard-nav-label" aria-hidden="true">Dashboard</span>
          {collapsed && <span className="dashboard-sidebar-tip" aria-hidden="true">Dashboard</span>}
        </NavLink>
        <NavLink to="/dashboard/workflows" onClick={onClose} className="dashboard-nav-item" aria-label="My Workflows">
          <Workflow size={19} aria-hidden="true" />
          <span className="dashboard-nav-label" aria-hidden="true">My Workflows</span>
          {collapsed && <span className="dashboard-sidebar-tip" aria-hidden="true">My Workflows</span>}
        </NavLink>
        <NavLink to="/dashboard/executions" onClick={onClose} className="dashboard-nav-item" aria-label="Executions">
          <History size={19} aria-hidden="true" />
          <span className="dashboard-nav-label" aria-hidden="true">Executions</span>
          {collapsed && <span className="dashboard-sidebar-tip" aria-hidden="true">Executions</span>}
        </NavLink>
        <NavLink to="/dashboard/integrations" onClick={onClose} className="dashboard-nav-item" aria-label="Integrations">
          <Cable size={19} aria-hidden="true" />
          <span className="dashboard-nav-label" aria-hidden="true">Integrations</span>
          {collapsed && <span className="dashboard-sidebar-tip" aria-hidden="true">Integrations</span>}
        </NavLink>
        <NavLink to="/dashboard/settings" onClick={onClose} className="dashboard-nav-item" aria-label="Settings">
          <Settings size={19} aria-hidden="true" />
          <span className="dashboard-nav-label" aria-hidden="true">Settings</span>
          {collapsed && <span className="dashboard-sidebar-tip" aria-hidden="true">Settings</span>}
        </NavLink>
      </nav>}

      {user && <div className="dashboard-sidebar-account" role="group" aria-label={user.name + ', ' + user.email}
        tabIndex={collapsed ? 0 : undefined}
      >
        <DashboardAvatar name={user.name} />
        <div className="dashboard-sidebar-identity" aria-hidden="true">
          <strong>{user.name}</strong>
          <span>{user.email}</span>
        </div>
        {collapsed && <span className="dashboard-sidebar-tip" aria-hidden="true">{user.name} · {user.email}</span>}
      </div>}
    </div>
  );
}
