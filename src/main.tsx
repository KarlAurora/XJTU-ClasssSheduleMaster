import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || '页面渲染发生未知错误',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[XJTU-Schedule-Master] UI render error:', error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 shadow-lg p-6 space-y-3">
            <h1 className="text-base font-bold text-slate-900">页面遇到了一点小问题</h1>
            <p className="text-xs text-slate-600 leading-relaxed">
              为避免白屏，应用已安全拦截此次界面异常。你的排课方案仍保存在本地浏览器中。
            </p>
            <div className="text-[11px] font-mono text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-2.5 break-all">
              {this.state.message}
            </div>
            <button
              onClick={() => window.location.reload()}
              className="w-full py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer"
            >
              重新加载页面
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
