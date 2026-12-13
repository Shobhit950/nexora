import { createElement, lazy, Suspense } from 'react';
import { Outlet, type RouteObject } from 'react-router-dom';
import { AuthProvider } from '../auth/AuthProvider';
import { AuthGate } from '../auth/AuthGate';
import { PlaceholderPage } from '../components/PlaceholderPage';
import { AppLayout } from '../layouts/AppLayout';
import { AuthPage } from '../pages/AuthPage';

const DashboardPage = lazy(() => import('../pages/DashboardPage').then(module => ({ default: module.DashboardPage })));
const DashboardLayout = lazy(() => import('../layouts/DashboardLayout').then(module => ({ default: module.DashboardLayout })));
const WorkflowsPage = lazy(() => import('../pages/WorkflowsPage').then(module => ({ default: module.WorkflowsPage })));
const WorkflowEditorPage = lazy(() => import('../pages/WorkflowEditorPage').then(module => ({ default: module.WorkflowEditorPage })));
const ExecutionsPage = lazy(() => import('../pages/ExecutionsPage').then(module => ({ default: module.ExecutionsPage })));
const ExecutionDetailsPage = lazy(() => import('../pages/ExecutionDetailsPage').then(module => ({ default: module.ExecutionDetailsPage })));
const IntegrationsPage = lazy(() => import('../pages/IntegrationsPage').then(module => ({ default: module.IntegrationsPage })));
const SettingsPage = lazy(() => import('../pages/SettingsPage').then(module => ({ default: module.SettingsPage })));
const LandingPage = lazy(() => import('../pages/LandingPage').then(module => ({ default: module.LandingPage })));

export const appRoutes = [
  {
    Component: AuthGate,
    children: [
      { path: '/login', element: createElement(AuthPage, { key: 'login', mode: 'login' }) },
      { path: '/signup', element: createElement(AuthPage, { key: 'signup', mode: 'signup' }) },
    ],
  },
  {
    element: createElement(AuthGate, { protectedRoute: true }),
    children: [{
      element: createElement(Suspense, {
        fallback: createElement('p', { role: 'status' }, 'Loading dashboard…'),
      }, createElement(DashboardLayout)),
      children: [
        { path: '/dashboard', Component: DashboardPage },
        { path: '/dashboard/workflows', Component: WorkflowsPage },
        { path: '/dashboard/workflows/:id', Component: WorkflowEditorPage },
        { path: '/dashboard/executions', Component: ExecutionsPage },
        { path: '/dashboard/executions/:id', Component: ExecutionDetailsPage },
        { path: '/dashboard/integrations', Component: IntegrationsPage },
        { path: '/dashboard/settings', Component: SettingsPage },
      ],
    }],
  },
  { path: '/', element: createElement(Suspense, null, createElement(LandingPage)) },
  {
    Component: AppLayout,
    children: [{
      path: '*',
      element: createElement(PlaceholderPage, { title: 'Page not found', description: 'Choose a page from the navigation.' }),
    }],
  },
] satisfies RouteObject[];

const DemoPage = lazy(() => import('../pages/DemoPage').then(module => ({ default: module.DemoPage })));

const DemoAnalyticsPage = lazy(() => import('../pages/DemoAnalyticsPage').then(module => ({ default: module.DemoAnalyticsPage })));

export const browserRoutes = [
  { path: '/demo', element: createElement(Suspense, {
    fallback: createElement('p', { role: 'status' }, 'Loading demo...'),
  }, createElement(DemoPage)), children: [
    { index: true, Component: WorkflowsPage },
    { path: 'workflows', Component: WorkflowsPage },
    { path: 'workflows/:id', Component: WorkflowEditorPage },
    { path: 'executions', Component: ExecutionsPage },
    { path: 'executions/:id', Component: ExecutionDetailsPage },
    { path: 'analytics', Component: DemoAnalyticsPage },
    { path: 'integrations', Component: IntegrationsPage },
    { path: 'settings', Component: SettingsPage },
  ] },
  { element: createElement(AuthProvider, null, createElement(Outlet)), children: appRoutes },
] satisfies RouteObject[];
