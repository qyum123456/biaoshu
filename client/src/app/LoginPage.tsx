// 登录/注册页：双标签切换登录与注册。视觉沿用应用设计令牌与面板/输入/按钮词汇，
// 与仪表盘、用户管理等特性保持同一浅色主题。注册成功后账号 status=pending，需管理员审批。
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth, register } from '../shared/api/auth';
import { useSystemSettings } from '../shared/api/system-settings';
import InitialPasswordChangeDialog from './InitialPasswordChangeDialog';
import logoUrl from '../../assets/logo.svg';

export default function LoginPage() {
  const {
    login,
    initialPasswordChange,
    changeInitialPassword,
    clearInitialPasswordChange,
  } = useAuth();
  const { data: systemSettings } = useSystemSettings();
  const systemName = systemSettings?.systemName || '飞侠标书通';
  const logoSrc = systemSettings?.logoDataUrl || logoUrl;

  // 浏览器标签标题跟随系统名（DB 可配）。登录态在 AppTopbar 同步。
  useEffect(() => {
    document.title = systemName;
  }, [systemName]);

  const [mode, setMode] = useState<'login' | 'register'>('login');
  // 两套表单各自独立：登录与注册互不影响，切换标签不会串数据
  const [loginAccount, setLoginAccount] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [regAccount, setRegAccount] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regConfirm, setRegConfirm] = useState('');
  const [regName, setRegName] = useState('');
  const [regDept, setRegDept] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const initialPasswordExpiryRef = useRef<number | null>(null);

  const returnInitialPasswordChangeToLogin = useCallback((message: string) => {
    initialPasswordExpiryRef.current = null;
    clearInitialPasswordChange();
    setMode('login');
    setLoginPassword('');
    setRegPassword('');
    setRegConfirm('');
    setInfo('');
    setError(message);
  }, [clearInitialPasswordChange]);

  const onInitialPasswordExpired = useCallback(() => {
    returnInitialPasswordChangeToLogin('改密凭证已过期，请重新登录');
  }, [returnInitialPasswordChangeToLogin]);

  useEffect(() => {
    if (initialPasswordChange) {
      initialPasswordExpiryRef.current = initialPasswordChange.expiresAt;
      return;
    }
    const previousExpiry = initialPasswordExpiryRef.current;
    if (previousExpiry !== null && Date.now() >= previousExpiry) {
      onInitialPasswordExpired();
    }
  }, [initialPasswordChange, onInitialPasswordExpired]);

  const switchMode = (next: 'login' | 'register') => {
    setMode(next);
    setError('');
    setInfo('');
  };

  const onLogin = async (e: FormEvent) => {
    e.preventDefault();
    // 账号可以是手机号、管理员账号或任意自定义账号，仅做非空校验。
    if (!loginAccount.trim()) {
      setError('请输入账号');
      return;
    }
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const result = await login(loginAccount.trim(), loginPassword);
      if (result === 'password-change-required') {
        setLoginPassword('');
      }
    } catch (err) {
      const ex = err as { response?: { data?: { error?: string } } };
      setError(ex.response?.data?.error || '登录失败');
    } finally {
      setBusy(false);
    }
  };

  const onRegister = async (e: FormEvent) => {
    e.preventDefault();
    if (!regAccount.trim()) {
      setError('请输入账号');
      return;
    }
    if (!regName.trim()) {
      setError('请输入姓名');
      return;
    }
    if (!regPassword) {
      setError('请输入密码');
      return;
    }
    if (regPassword !== regConfirm) {
      setError('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    setError('');
    setInfo('');
    try {
      const msg = await register(regAccount.trim(), regPassword, regName.trim(), regDept.trim());
      setRegConfirm('');
      setRegPassword('');
      setRegName('');
      setRegDept('');
      setRegAccount('');
      setError('');
      setMode('login');
      setInfo(msg || '注册成功，请等待管理员审批后登录');
    } catch (err) {
      const ex = err as { response?: { data?: { error?: string } } };
      setError(ex.response?.data?.error || '注册失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <form className="login-card" onSubmit={mode === 'login' ? onLogin : onRegister}>
        <div className="login-brand">
          <img src={logoSrc} alt="" />
          <span className="section-kicker">欢迎使用</span>
          <h2>{systemName}</h2>
          <p>{mode === 'login' ? '登录以进入工作台' : '注册账号，提交后等待管理员审批'}</p>
        </div>

        <div className="login-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={`login-tab${mode === 'login' ? ' is-active' : ''}`}
            onClick={() => switchMode('login')}
          >
            登录
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={`login-tab${mode === 'register' ? ' is-active' : ''}`}
            onClick={() => switchMode('register')}
          >
            注册
          </button>
        </div>

        <label className="login-field">
          <span>账号</span>
          <input
            value={mode === 'login' ? loginAccount : regAccount}
            onChange={(e) => (mode === 'login' ? setLoginAccount(e.target.value) : setRegAccount(e.target.value))}
            placeholder={mode === 'login' ? '请输入账号' : '请输入账号，手机号或自定义均可'}
            autoComplete="username"
          />
        </label>

        {mode === 'register' && (
          <>
            <label className="login-field">
              <span>姓名</span>
              <input
                value={regName}
                onChange={(e) => setRegName(e.target.value)}
                placeholder="请输入姓名"
                autoComplete="name"
              />
            </label>
            <label className="login-field">
              <span>部门</span>
              <input
                value={regDept}
                onChange={(e) => setRegDept(e.target.value)}
                placeholder="选填，如 投标部"
                autoComplete="organization"
              />
            </label>
          </>
        )}

        <label className="login-field">
          <span>密码</span>
          <input
            type="password"
            value={mode === 'login' ? loginPassword : regPassword}
            onChange={(e) => (mode === 'login' ? setLoginPassword(e.target.value) : setRegPassword(e.target.value))}
            placeholder="请输入密码"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          />
        </label>

        {mode === 'register' && (
          <label className="login-field">
            <span>确认密码</span>
            <input
              type="password"
              value={regConfirm}
              onChange={(e) => setRegConfirm(e.target.value)}
              placeholder="再次输入密码"
              autoComplete="new-password"
            />
          </label>
        )}

        {error && <p className="login-message is-error">{error}</p>}
        {info && <p className="login-message is-success">{info}</p>}

        <button type="submit" className="primary-action login-submit" disabled={busy}>
          {busy ? (mode === 'login' ? '登录中…' : '提交中…') : mode === 'login' ? '登录' : '注册'}
        </button>
      </form>

      <InitialPasswordChangeDialog
        key={initialPasswordChange?.expiresAt ?? 'closed'}
        open={initialPasswordChange !== null}
        expiresAt={initialPasswordChange?.expiresAt ?? null}
        onSubmit={changeInitialPassword}
        onExpired={onInitialPasswordExpired}
        onTerminalError={returnInitialPasswordChangeToLogin}
      />
    </div>
  );
}
