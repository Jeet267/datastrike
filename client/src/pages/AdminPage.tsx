import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, errMsg, type Group, type Role, type User } from '../api';
import { useAuth } from '../auth';
import { Empty, ErrorState, Spinner, useUi } from '../ui';

const ROLES: Role[] = ['admin', 'editor', 'viewer'];

export function AdminPage() {
  const { me, refresh } = useAuth();
  const { toast, confirm } = useUi();
  const [users, setUsers] = useState<User[] | null>(null);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savingRole, setSavingRole] = useState<string | null>(null);
  const [groupName, setGroupName] = useState('');
  const [groupError, setGroupError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [u, g] = await Promise.all([api.listUsers(), api.listGroups()]);
      setUsers(u);
      setGroups(g);
    } catch (e) {
      setError(errMsg(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function changeRole(u: User, role: Role) {
    if (role === u.role) return;
    if (u._id === me?._id) {
      const ok = await confirm({
        title: 'Change your own role?',
        message: `You will lose admin access immediately if you change your role to ${role}.`,
        confirmLabel: 'Change my role',
        danger: true,
      });
      if (!ok) return;
    }
    setSavingRole(u._id);
    try {
      await api.setRole(u._id, role);
      toast(`${u.displayName} is now ${role === 'admin' ? 'an' : 'a'} ${role}. It takes effect on their next action.`, 'success');
      if (u._id === me?._id) await refresh();
      await load();
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setSavingRole(null);
    }
  }

  async function createGroup(e: FormEvent) {
    e.preventDefault();
    const name = groupName.trim();
    if (!name) {
      setGroupError('Enter a group name.');
      return;
    }
    setCreating(true);
    setGroupError(null);
    try {
      await api.createGroup(name);
      setGroupName('');
      toast(`Created group ${name}`, 'success');
      await load();
    } catch (err) {
      setGroupError(errMsg(err));
    } finally {
      setCreating(false);
    }
  }

  async function run(fn: () => Promise<void>, success: string) {
    try {
      await fn();
      toast(success, 'success');
    } catch (e) {
      toast(errMsg(e));
    } finally {
      await load();
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!users || !groups) return <Spinner />;

  const membersOf = (g: Group): User[] =>
    g.memberIds ? users.filter((u) => g.memberIds?.includes(u._id)) : users.filter((u) => u.groupIds?.includes(g._id));

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Admin</h1>
          <p className="muted">Role and group changes take effect on the person's very next action.</p>
        </div>
      </div>

      <div className="admin-grid">
        <div className="card">
          <h2>Users</h2>
          <table className="table table-compact">
            <thead>
              <tr>
                <th>Name</th>
                <th>Username</th>
                <th>Role</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u._id}>
                  <td data-label="Name">
                    {u.displayName}
                    {u._id === me?._id && <span className="muted small"> (you)</span>}
                  </td>
                  <td data-label="Username">{u.username}</td>
                  <td data-label="Role">
                    <select
                      aria-label={`Role for ${u.displayName}`}
                      value={u.role}
                      disabled={savingRole === u._id}
                      onChange={(e) => void changeRole(u, e.target.value as Role)}
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {r[0]?.toUpperCase()}
                          {r.slice(1)}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card">
          <h2>Groups</h2>
          <form className="form-row" onSubmit={createGroup}>
            <input placeholder="New group name" aria-label="New group name" value={groupName} onChange={(e) => setGroupName(e.target.value)} maxLength={80} />
            <button className="btn btn-primary btn-sm" disabled={creating}>
              {creating ? 'Creating…' : 'Create group'}
            </button>
          </form>
          {groupError && (
            <div className="alert alert-error" role="alert">
              {groupError}
            </div>
          )}

          {groups.length === 0 ? (
            <Empty title="No groups yet">Create a group to share documents with several people at once.</Empty>
          ) : (
            <div className="groups">
              {groups.map((g) => {
                const members = membersOf(g);
                const nonMembers = users.filter((u) => !members.some((m) => m._id === u._id));
                return (
                  <div key={g._id} className="group">
                    <div className="group-head">
                      <strong>{g.name}</strong>
                      <span className="muted small">
                        {members.length} member{members.length === 1 ? '' : 's'}
                      </span>
                      <button
                        className="btn btn-sm btn-danger-ghost push-right"
                        onClick={async () => {
                          const ok = await confirm({
                            title: `Delete group "${g.name}"?`,
                            message: 'Members will immediately lose any access that came from this group.',
                            confirmLabel: 'Delete group',
                            danger: true,
                          });
                          if (ok) await run(() => api.deleteGroup(g._id), `Deleted group ${g.name}`);
                        }}
                      >
                        Delete
                      </button>
                    </div>
                    {members.length > 0 ? (
                      <ul className="chips">
                        {members.map((m) => (
                          <li key={m._id} className="chip">
                            {m.displayName}
                            <button
                              className="chip-x"
                              aria-label={`Remove ${m.displayName} from ${g.name}`}
                              onClick={() => void run(() => api.removeMember(g._id, m._id), `Removed ${m.displayName} from ${g.name}`)}
                            >
                              ×
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="muted small">No members.</p>
                    )}
                    {nonMembers.length > 0 && (
                      <select
                        aria-label={`Add member to ${g.name}`}
                        value=""
                        onChange={(e) => {
                          const u = users.find((x) => x._id === e.target.value);
                          if (u) void run(() => api.addMember(g._id, u._id), `Added ${u.displayName} to ${g.name}`);
                        }}
                      >
                        <option value="">Add a member…</option>
                        {nonMembers.map((u) => (
                          <option key={u._id} value={u._id}>
                            {u.displayName} ({u.role})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
