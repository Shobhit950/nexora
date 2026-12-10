import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router-dom';
import { RouterProvider } from 'react-router/dom';
import '@fontsource-variable/manrope';
import '@fontsource-variable/space-grotesk';
import { AuthProvider } from './auth/AuthProvider';
import { appRoutes } from './routes/appRoutes';
import './styles.css';

const router = createBrowserRouter(appRoutes);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  </StrictMode>,
);
