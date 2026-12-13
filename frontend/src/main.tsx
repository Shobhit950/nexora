import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter } from 'react-router-dom';
import { RouterProvider } from 'react-router/dom';
import '@fontsource-variable/manrope';
import '@fontsource-variable/space-grotesk';
import { browserRoutes } from './routes/appRoutes';
import './styles.css';

const router = createBrowserRouter(browserRoutes);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
