import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from './AuthProvider';
import { authError } from './api';

export function useSignOut(hasUnsavedChanges = false) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function signOut() {
    if (pending.current || (hasUnsavedChanges && !window.confirm('Sign out and discard your unsaved workflow changes?'))) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await logout();
      navigate('/login', { replace: true });
    } catch (error) {
      setError(authError(error, 'Unable to sign out. Try again.').message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return { signOut, busy, error };
}
