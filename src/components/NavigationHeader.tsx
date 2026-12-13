'use client';

import { useAuth } from '@/contexts/AuthContext';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';

export default function NavigationHeader() {
  const { user, stores, activeStoreId, setActiveStoreId, logout } = useAuth();
  const pathname = usePathname();
  const router = useRouter();

  const handleLogout = async () => {
    if (!confirm('ログアウトしますか？')) return;
    await logout();
  };

  // セレクトボックスの値が変わったとき（"manager" または 店舗IDの数値文字列）
  const handleStoreChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    try {
      const res = await fetch('/api/auth/store', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // "manager" はそのまま、数値文字列は数値に変換して送る
        body: JSON.stringify({ store_id: val === 'manager' ? 'manager' : Number(val) })
      });
      
      if (res.ok) {
        setActiveStoreId(val === 'manager' ? 'manager' : Number(val));
        // Next.jsのキャッシュをクリアして状態を更新
        router.refresh();
        setTimeout(() => {
          window.location.reload();
        }, 200);
      }
    } catch (error) {
      console.error('Failed to switch store', error);
    }
  };

  const isProduction = process.env.NODE_ENV === 'production';
  const headerBgClass = isProduction ? "bg-[#f1f3f4] border-slate-200" : "bg-[#f7f0e5] border-[#ebe4d9]";
  const headerTextClass = isProduction ? "text-slate-900" : "text-orange-950";
  const headerSubtitleClass = isProduction ? "text-slate-600" : "text-orange-700";

  // ログイン画面ではヘッダーのツールバーをシンプルに
  if (pathname === '/login') {
    return (
      <header className={`${headerBgClass} shadow-sm border-b relative overflow-hidden`}>
        <div className="container mx-auto px-4 py-3 flex items-center justify-center relative z-10">
          <img src="/logo-pat.png" alt="Bakery Batch Engine" className="h-14 sm:h-20 w-auto object-contain drop-shadow-sm rounded-lg" />
        </div>
      </header>
    );
  }

  const role = user?.role;
  const isMasterOrAdmin = role === 'admin' || role === 'master';
  const isManager = role === 'manager';
  const isXmasUser = ['tokyo_store', 'regional_store', 'xmas_manager', 'xmas_factory', 'xmas_headquarters'].includes(role || '');

  // マネージャーが担当できる店舗リスト（自分のstoreIds に含まれるもの）
  const managerStores = isManager
    ? stores.filter(s => user?.storeIds?.includes(s.id))
    : [];

  return (
    <header className={`${headerBgClass} shadow-sm border-b relative overflow-hidden`}>
      <div className="container mx-auto px-4 py-3 flex items-center justify-between relative z-10">
        <Link href="/" className="hover:opacity-80 transition-opacity flex items-end gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img 
            src="/logo-pat.png" 
            alt="Bakery Batch Engine" 
            className="h-14 sm:h-20 w-auto object-contain drop-shadow-sm rounded-lg"
          />
          <span className={`text-xs font-bold mb-2 ${headerSubtitleClass}`}>Ver. 5.58AI</span>
        </Link>
        
        {/* ユーザー情報＆ログアウト */}
        {user && (
          <div className="flex items-center gap-4">
            
            {/* ===== マネージャー専用：モード切り替えセレクト ===== */}
            {isManager && managerStores.length > 0 && (
              <div className="hidden sm:flex items-center bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5">
                <span className="text-xs font-bold text-emerald-700 mr-2">🏢 表示:</span>
                <select
                  value={String(activeStoreId ?? 'manager')}
                  onChange={handleStoreChange}
                  className="bg-transparent text-sm font-bold text-emerald-900 outline-none cursor-pointer"
                >
                  {/* マネージャーモード（デフォルト）を先頭に配置 */}
                  <option value="manager">📊 マネージャーモード</option>
                  {/* 担当店舗の一覧 */}
                  {managerStores.map(store => (
                    <option key={store.id} value={store.id}>
                      🏪 {store.store_name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* ===== 企業ロス統括管理者・エリアロス統括マネージャー・本部閲覧専用：店舗を切り替えるセレクト（スマホでも表示） ===== */}
            {(role === 'company_loss_manager' || role === 'area_loss_manager' || role === 'hq_loss_viewer') && stores.length > 0 && pathname !== '/store-manager/analytics' && pathname !== '/store-manager/all-stores' && (
              <div className="flex items-center bg-emerald-50 border border-emerald-200 rounded-lg px-2 sm:px-3 py-1.5">
                <span className="text-xs font-bold text-emerald-700 mr-1 sm:mr-2">🏪 店舗:</span>
                <select
                  value={String(activeStoreId ?? '')}
                  onChange={handleStoreChange}
                  className="bg-transparent text-xs sm:text-sm font-bold text-emerald-900 outline-none cursor-pointer max-w-[7.5rem] sm:max-w-none"
                >
                  {stores.map(store => (
                    <option key={store.id} value={store.id}>
                      {store.store_name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* ===== シェフ向け：店舗表示UI（master/admin/manager/super_admin/企業・エリアロス管理者/本部閲覧は別の場所で管理）===== */}
            {stores.length > 0 && activeStoreId && !isManager && !isMasterOrAdmin && role !== 'super_admin' && role !== 'company_loss_manager' && role !== 'area_loss_manager' && role !== 'hq_loss_viewer' && !isXmasUser && (
              <div className="hidden sm:flex items-center bg-slate-100 rounded-lg px-3 py-1.5 border border-slate-200">
                <span className="text-xs font-bold text-slate-500 mr-2">📍 店舗:</span>
                {(user.storeIds && user.storeIds.length > 1) ? (
                  <select 
                    value={String(activeStoreId)} 
                    onChange={handleStoreChange}
                    className="bg-transparent text-sm font-bold text-slate-800 outline-none cursor-pointer"
                  >
                    {stores.filter(s => user.storeIds?.includes(s.id)).map(store => (
                      <option key={store.id} value={store.id}>{store.store_name}</option>
                    ))}
                  </select>
                ) : (
                  <span className="text-sm font-bold text-slate-800">
                    {stores.find(s => s.id === activeStoreId)?.store_name || '未設定'}
                  </span>
                )}
              </div>
            )}

            {/* Super Admin 用バッジ */}
            {role === 'super_admin' && (
              <div className="hidden sm:flex items-center bg-indigo-50 border border-indigo-200 rounded-lg px-3 py-1.5">
                <span className="text-xs font-bold text-indigo-700">👑 システム全体管理</span>
              </div>
            )}

            <div className="text-right hidden sm:block border-l border-slate-200 pl-4">
              <div className={`text-sm font-bold ${headerTextClass}`}>{user.displayName}</div>
              <div className={`text-xs uppercase tracking-wider ${headerSubtitleClass}`}>{role === 'tokyo_store' ? '首都圏店舗' : role === 'regional_store' ? '地方店舗' : role === 'xmas_manager' ? 'クリスマスマネージャー' : role === 'xmas_factory' ? '工場アカウント' : role === 'xmas_headquarters' ? '本部アカウント（閲覧専用）' : role === 'hq_loss_viewer' ? '本部閲覧' : user.role} Mode</div>
            </div>
            <button 
              onClick={handleLogout}
              className={`text-sm px-4 py-2 font-bold rounded-lg transition-colors ml-2 ${isProduction ? 'bg-white hover:bg-slate-100 text-slate-800 border border-slate-300' : 'bg-white hover:bg-orange-50 text-orange-800 border border-orange-200'}`}
            >
              Logout
            </button>
          </div>
        )}
      </div>

      {role === 'xmas_headquarters' && (
        <div className="bg-indigo-50/70 border-t border-indigo-100 px-4 py-2 flex items-center gap-4 overflow-x-auto text-sm">
          <span className="font-bold text-indigo-700 flex-shrink-0 mr-2">🏛️ 本部メニュー:</span>
          <Link href="/xmas/orders" className={`font-bold flex-shrink-0 ${pathname === '/xmas/orders' ? 'text-indigo-800 underline' : 'text-slate-600 hover:text-indigo-700'}`}>
            📋 各店受注一覧（閲覧）
          </Link>
          <Link href="/xmas/factory" className={`font-bold flex-shrink-0 ${pathname === '/xmas/factory' ? 'text-indigo-800 underline' : 'text-slate-600 hover:text-indigo-700'}`}>
            🏭 工場出荷集計（閲覧）
          </Link>
        </div>
      )}

      {/* 管理者・マスタモード・Super Admin・ロス管理ロール時のみ表示される追加ナビゲーションバー */}
      {(role === 'master' || role === 'admin' || role === 'super_admin' || role === 'store_loss_manager' || role === 'company_loss_manager' || role === 'area_loss_manager' || role === 'hq_loss_viewer') && (
        <div className="bg-slate-100 border-t border-slate-200 px-4 py-2 flex items-center gap-4 overflow-x-auto text-sm">
          {role === 'super_admin' && (
            <>
              <span className="font-bold text-indigo-500 flex-shrink-0 mr-2">SaaS Management:</span>
              <Link href="/super-admin" className="font-bold flex-shrink-0 text-indigo-600 hover:text-indigo-800 bg-indigo-50 px-3 py-1 rounded-md border border-indigo-100">
                🚀 スーパー管理者ダッシュボードへ
              </Link>
              <Link href="/admin/xmas-accounts" className={`font-bold flex-shrink-0 ${pathname === '/admin/xmas-accounts' ? 'text-red-600' : 'text-slate-600 hover:text-red-700'} bg-red-50 px-3 py-1 rounded-md border border-red-200`}>
                🎄 クリスマスアカウント管理
              </Link>
            </>
          )}

          {role === 'master' && (
            <>
              <span className="font-bold text-slate-500 flex-shrink-0 mr-2">Master Menu:</span>
              <Link href="/admin/ingredients" className={`font-bold flex-shrink-0 ${pathname === '/admin/ingredients' ? 'text-amber-600' : 'text-slate-500 hover:text-slate-800'}`}>🍳 材料マスタ</Link>
              <Link href="/admin/doughs" className={`font-bold flex-shrink-0 ${pathname === '/admin/doughs' ? 'text-amber-600' : 'text-slate-500 hover:text-slate-800'}`}>🥣 生地マスタ</Link>
              <Link href="/admin/wips" className={`font-bold flex-shrink-0 ${pathname === '/admin/wips' ? 'text-amber-600' : 'text-slate-500 hover:text-slate-800'}`}>🍯 仕掛品マスタ</Link>
              <Link href="/admin/products" className={`font-bold flex-shrink-0 ${pathname === '/admin/products' ? 'text-amber-600' : 'text-slate-500 hover:text-slate-800'}`}>🥁 商品マスタ</Link>
            </>
          )}
          
          {role === 'admin' && (
            <>
              <span className="font-bold text-slate-500 flex-shrink-0 mr-2">Admin Menu:</span>
              <Link href="/admin/users" className={`font-bold flex-shrink-0 ${pathname === '/admin/users' ? 'text-amber-600' : 'text-slate-500 hover:text-slate-800'}`}>👥 ユーザー管理</Link>
              <Link href="/admin/stores" className={`font-bold flex-shrink-0 ${pathname === '/admin/stores' ? 'text-amber-600' : 'text-slate-500 hover:text-slate-800'}`}>🏪 店舗・設備管理</Link>
              <Link href="/admin/xmas-accounts" className={`font-bold flex-shrink-0 ${pathname === '/admin/xmas-accounts' ? 'text-red-600' : 'text-slate-500 hover:text-red-700'}`}>🎄 クリスマスアカウント管理</Link>
            </>
          )}

          {(role === 'store_loss_manager' || role === 'company_loss_manager' || role === 'area_loss_manager' || role === 'hq_loss_viewer') && (
            <>
              <span className="font-bold text-slate-500 flex-shrink-0 mr-2">
                {role === 'hq_loss_viewer' ? '本部閲覧:' : 'Loss Menu:'}
              </span>
              <Link href="/store-manager/waste" className={`font-bold flex-shrink-0 ${pathname === '/store-manager/waste' ? 'text-emerald-600' : 'text-slate-500 hover:text-slate-800'}`}>
                {role === 'hq_loss_viewer' ? '📸 実売上・ロス記録(閲覧)' : '📸 実売上・ロス登録'}
              </Link>
              <Link href="/store-manager/analytics" className={`font-bold flex-shrink-0 ${pathname === '/store-manager/analytics' ? 'text-emerald-600' : 'text-slate-500 hover:text-slate-800'}`}>📊 実績解析</Link>
              {(role === 'company_loss_manager' || role === 'area_loss_manager' || role === 'hq_loss_viewer') && (
                <Link
                  href="/store-manager/all-stores"
                  className={`font-bold flex-shrink-0 px-2.5 py-0.5 rounded-md border transition-colors ${
                    pathname === '/store-manager/all-stores'
                      ? 'bg-emerald-600 text-white border-emerald-700'
                      : 'text-emerald-700 hover:text-emerald-900 bg-emerald-50 border-emerald-200'
                  }`}
                >
                  📋 全店一覧
                </Link>
              )}
              <Link href="/store-manager/profile" className={`font-bold flex-shrink-0 ${pathname === '/store-manager/profile' ? 'text-emerald-600' : 'text-slate-500 hover:text-slate-800'}`}>
                {role === 'hq_loss_viewer' ? '🏪 店舗基礎(閲覧)' : '🏪 店舗基礎データ'}
              </Link>
              <Link href="/store-manager/products" className={`font-bold flex-shrink-0 ${pathname === '/store-manager/products' ? 'text-emerald-600' : 'text-slate-500 hover:text-slate-800'}`}>
                {role === 'hq_loss_viewer' ? '🏷️ 商品マスタ(閲覧)' : '🏷️ 販売商品マスタ'}
              </Link>
              <Link href="/" className={`font-bold flex-shrink-0 px-3 py-1 rounded-md border ${pathname === '/' ? 'text-emerald-700 bg-emerald-100 border-emerald-300' : 'text-slate-700 bg-white border-slate-300 hover:bg-slate-50'}`}>🏠 HOME</Link>
            </>
          )}
        </div>
      )}
    </header>
  );
}
