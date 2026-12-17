import { useIsFocused } from "@react-navigation/native";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState } from "react";

const STATIC_HIDE_SIDEBAR_PREFIXES = ["/user/exam", "/user/lesson"];

export function isStaticHideSidebarPath(pathname: string): boolean {
  return STATIC_HIDE_SIDEBAR_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

type DesktopShellContextValue = {
  managedByLayout: boolean;
  setHiddenToken: (token: string, active: boolean) => void;
};

const DesktopShellContext = createContext<DesktopShellContextValue>({
  managedByLayout: false,
  setHiddenToken: () => {},
});

export function useDesktopShell() {
  return useContext(DesktopShellContext);
}

export function useDesktopShellController(pathname: string) {
  const [hiddenTokens, setHiddenTokens] = useState<string[]>([]);

  const setHiddenToken = useCallback((token: string, active: boolean) => {
    setHiddenTokens((prev) => {
      const exists = prev.includes(token);
      if (active) {
        return exists ? prev : [...prev, token];
      }
      return exists ? prev.filter((item) => item !== token) : prev;
    });
  }, []);

  const contextValue = useMemo<DesktopShellContextValue>(
    () => ({
      managedByLayout: true,
      setHiddenToken,
    }),
    [setHiddenToken],
  );

  const sidebarHidden = isStaticHideSidebarPath(pathname) || hiddenTokens.length > 0;

  return {
    Provider: DesktopShellContext.Provider,
    contextValue,
    sidebarHidden,
  };
}

export function useHideDesktopSidebar(hidden: boolean) {
  const { managedByLayout, setHiddenToken } = useContext(DesktopShellContext);
  const isFocused = useIsFocused();
  const token = useId();

  useEffect(() => {
    if (!managedByLayout || !hidden || !isFocused) {
      return;
    }
    setHiddenToken(token, true);
    return () => {
      setHiddenToken(token, false);
    };
  }, [hidden, isFocused, managedByLayout, setHiddenToken, token]);
}
