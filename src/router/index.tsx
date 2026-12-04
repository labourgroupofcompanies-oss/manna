import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

interface RouterContextType {
  currentPath: string;
  currentSearch: string;
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

const RouterContext = createContext<RouterContextType>({
  currentPath: typeof window !== 'undefined' ? window.location.pathname : '/',
  currentSearch: typeof window !== 'undefined' ? window.location.search : '',
  navigate: () => {}
});

function normalizePath(path: string): string {
  if (!path) return '/';
  // Remove trailing slashes (except root '/')
  const clean = path.replace(/\/+$/, '');
  return clean === '' ? '/' : clean;
}

function splitUrlTarget(to: string): { pathname: string; fullTarget: string } {
  if (!to) return { pathname: '/', fullTarget: '/' };
  const match = to.match(/^([^?#]*)(.*)$/);
  const rawPathname = match ? match[1] : to;
  const suffix = match ? match[2] : '';
  const pathname = normalizePath(rawPathname);
  return { pathname, fullTarget: `${pathname}${suffix}` };
}

export const RouterProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentPath, setCurrentPath] = useState<string>(() => {
    if (typeof window === 'undefined') return '/';
    return normalizePath(window.location.pathname);
  });
  const [currentSearch, setCurrentSearch] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    return window.location.search;
  });

  useEffect(() => {
    const handlePopState = () => {
      setCurrentPath(normalizePath(window.location.pathname));
      setCurrentSearch(window.location.search);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    const { pathname, fullTarget } = splitUrlTarget(to);
    if (options?.replace) {
      window.history.replaceState(null, '', fullTarget);
    } else {
      window.history.pushState(null, '', fullTarget);
    }
    setCurrentPath(pathname);
    setCurrentSearch(typeof window !== 'undefined' ? window.location.search : '');
    window.scrollTo(0, 0);
  }, []);

  return (
    <RouterContext.Provider value={{ currentPath, currentSearch, navigate }}>
      {children}
    </RouterContext.Provider>
  );
};

export const useRouter = (): RouterContextType => {
  const context = useContext(RouterContext);
  if (!context) {
    throw new Error('useRouter must be used within a RouterProvider');
  }
  return context;
};

interface LinkProps extends React.AnchorHTMLAttributes<HTMLAnchorElement> {
  href: string;
  replace?: boolean;
}

export const Link: React.FC<LinkProps> = ({ href, replace = false, onClick, children, ...rest }) => {
  const { navigate } = useRouter();

  const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    // Let browser handle external links, open in new tab (meta/ctrl), etc.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || href.startsWith('http://') || href.startsWith('https://')) {
      if (onClick) onClick(e);
      return;
    }

    e.preventDefault();
    if (onClick) onClick(e);
    navigate(href, { replace });
  };

  return (
    <a href={href} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
};
