import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { IdentityGate } from './identity/IdentityGate.tsx';
import { StaffAuthPage } from './pages/StaffAuthPage.tsx';
import './index.css';

const isStaffRoute = window.location.pathname.replace(/\/+$/, '') === '/staff';

createRoot(document.getElementById('root')!).render(
  isStaffRoute ? (
    <StaffAuthPage />
  ) : (
    <IdentityGate>
      <App />
    </IdentityGate>
  )
);
