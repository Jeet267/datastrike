import { useState, type FormEvent } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth';
import { errMsg } from '../api';

const DEMO = [
  { username: 'alice', role: 'Admin' },
  { username: 'bob', role: 'Editor' },
  { username: 'charlie', role: 'Editor' },
  { username: 'david', role: 'Viewer' },
];
const DEMO_PASSWORD = 'Password123!';

export function LoginPage() {
  const { me, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const state = (location.state ?? {}) as { from?: string; expired?: boolean };

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(state.expired ? 'Your session has ended. Please sign in again.' : null);

  if (me) return <Navigate to={state.from && state.from !== '/login' ? state.from : '/'} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('Enter your username and password.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await login(username.trim(), password);
      navigate(state.from && state.from !== '/login' ? state.from : '/', { replace: true });
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="brand brand-lg">
          <span className="brand-mark" aria-hidden>
            DS
          </span>
          <span className="brand-name">DataStride Workspace</span>
        </div>
        <h1>Sign in</h1>
        <form onSubmit={submit} noValidate>
          <label className="field">
            <span>Username</span>
            <input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} />
          </label>
          <label className="field">
            <span>Password</span>
            <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}
          <button className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        <div className="demo">
          <div className="demo-title">Demo accounts (password <code>{DEMO_PASSWORD}</code>)</div>
          <div className="demo-list">
            {DEMO.map((d) => (
              <button
                key={d.username}
                type="button"
                className="demo-user"
                onClick={() => {
                  setUsername(d.username);
                  setPassword(DEMO_PASSWORD);
                  setError(null);
                }}
              >
                <strong>{d.username}</strong>
                <span className="muted small">{d.role}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
