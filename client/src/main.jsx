import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from './auth.jsx';
import { UnitProvider } from './unit.jsx';
import App from './App.jsx';
import './styles.css';

// Apply the saved light/dark choice before the first paint (no choice = follow the device).
try {
  const theme = localStorage.getItem('lwe.theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {
  /* private mode */
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <UnitProvider>
          <App />
        </UnitProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
);
