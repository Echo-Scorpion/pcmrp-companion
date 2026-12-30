import { Suspense, lazy, useEffect, useContext } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { AppLayout } from './layouts/AppLayout';
import { CurrentUserContext } from './hooks/useCurrentUser';
import { useDefaultModuleRouting } from './hooks/useDefaultModuleRouting';
import { CORE_HOME, CORE_PATHS } from './lib/coreNavigation';

const BookBuilder = lazy(() =>
  import('./pages/BookBuilder').then((m) => ({ default: m.BookBuilder })),
);
const ProductionOrders = lazy(() =>
  import('./pages/ProductionOrders').then((m) => ({ default: m.ProductionOrders })),
);
const WorkOrders = lazy(() =>
  import('./pages/WorkOrders').then((m) => ({ default: m.WorkOrders })),
);
const InventoryBrowser = lazy(() =>
  import('./pages/InventoryBrowser').then((m) => ({ default: m.InventoryBrowser })),
);
const DrawingBrowser = lazy(() =>
  import('./pages/DrawingBrowser').then((m) => ({ default: m.DrawingBrowser })),
);

function DefaultModuleRouter() {
  const ctx = useContext(CurrentUserContext);
  useDefaultModuleRouting(ctx?.currentUser ?? null);
  return <Outlet />;
}

function App() {
  useEffect(() => {
    document.getElementById('splash')?.remove();
  }, []);
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppLayout />}>
          <Route element={<DefaultModuleRouter />}>
            <Route
              element={
                <Suspense fallback={<div className="p-4 text-steel">Loading...</div>}>
                  <Outlet />
                </Suspense>
              }
            >
              <Route path={CORE_PATHS.books} element={<BookBuilder />} />
              <Route path={CORE_PATHS.productionOrders} element={<ProductionOrders />} />
              <Route path={CORE_PATHS.workOrders} element={<WorkOrders />} />
              <Route path={CORE_PATHS.inventory} element={<InventoryBrowser />} />
              <Route path={CORE_PATHS.drawings} element={<DrawingBrowser />} />
            </Route>
            <Route
              path="production/book-builder"
              element={<Navigate to={CORE_PATHS.books} replace />}
            />
            <Route
              path="production/orders"
              element={<Navigate to={CORE_PATHS.productionOrders} replace />}
            />
            <Route
              path="production/work-orders"
              element={<Navigate to={CORE_PATHS.workOrders} replace />}
            />
            <Route path="*" element={<Navigate to={CORE_HOME} replace />} />
          </Route>
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

export default App;
