// Load RouterProvider through Vite so the boundary and the test use the same router context.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createMemoryRouter, RouterProvider } from 'react-router';

export function renderRouteError(ErrorBoundary: React.ComponentType, error: unknown) {
  const router = createMemoryRouter([
    { id: 'root', path: '/', Component: () => null, ErrorBoundary },
  ], { hydrationData: { errors: { root: error } } });
  try {
    return renderToStaticMarkup(React.createElement(RouterProvider, { router }));
  } finally {
    router.dispose();
  }
}
