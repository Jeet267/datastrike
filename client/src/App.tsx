import { useEffect, type ReactNode } from 'react';
import { BrowserRouter, Navigate, NavLink, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import { UiProvider, Spinner } from './ui';
import { LoginPage } from './pages/LoginPage';
import { DocumentsPage } from './pages/DocumentsPage';
import { TrashPage } from './pages/TrashPage';
import { AdminPage } from './pages/AdminPage';
import { PublicViewer } from './pages/PublicViewer';

export function App() {
  return (
    <BrowserRouter>
      <UiProvider>
        <AuthProvider>
          <Routes>
            {/* Public link viewer: no app shell, no session. */}
            <Route path="/s/:token" element={<PublicViewer />} />
            <Route path="/login" element={<LoginPage />} />
            <Route element={<RequireAuth />}>
              <Route element={<Shell />}>
                <Route index element={<DocumentsPage />} />
                <Route path="trash" element={<TrashPage />} />
                <Route
                  path="admin"
                  element={
                    <AdminOnly>
                      <AdminPage />
                    </AdminOnly>
                  }
                />
              </Route>
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </AuthProvider>
      </UiProvider>
    </BrowserRouter>
  );
}

function RequireAuth() {
  const { me } = useAuth();
  const location = useLocation();
  if (me === undefined) return <Spinner label="Checking your session…" />;
  if (me === null) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <Outlet />;
}

/** UI convenience only: the server enforces admin-only access on every admin endpoint. */
function AdminOnly({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  if (me?.role !== 'admin') return <Navigate to="/" replace />;
  return <>{children}</>;
}

function Shell() {
  const { me, logout, refresh } = useAuth();
  const location = useLocation();

  // Re-read role on every navigation so a role change is reflected in the UI quickly.
  useEffect(() => {
    void refresh();
  }, [location.pathname, refresh]);

  if (!me) return null;
  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <span className="brand-mark" aria-hidden>
              DS
            </span>
            <span className="brand-name">DataStride Workspace</span>
          </div>
          <nav className="nav">
            <NavLink to="/" end>
              Documents
            </NavLink>
            <NavLink to="/trash">Trash</NavLink>
            {me.role === 'admin' && <NavLink to="/admin">Admin</NavLink>}
          </nav>
          <div className="user">
            <span className="user-name">{me.displayName}</span>
            <span className={`role role-${me.role}`}>{me.role}</span>
            <button className="btn btn-sm btn-ghost" onClick={() => void logout()}>
              Sign out
            </button>
          </div>
        </div>
      </header>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
