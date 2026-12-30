import { createContext, useCallback, useContext, useEffect, useMemo, useState, } from "react";
import type { IntranetAccess } from "../models/IntranetAcces";
import { SESSION_EXPIRED_EVENT } from "../services/apiClient";
import type { AuthUser, LoginRequest } from "../models/Auth";
import { authService } from "../services/authService";

const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const ACTIVITY_INTERVAL_MS = 30 * 1000;

const LAST_ACTIVITY_KEY = "lastActivity";
const LAST_ACTIVITY_SYNC_KEY = "lastActivitySync";

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  loadingAuth: boolean;
  isAuthenticated: boolean;

  logout: () => void;
  hasPermission: (path: string) => boolean;
  login: (data: LoginRequest) => Promise<void>;
  intranetAccess: (data: IntranetAccess) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const hasIdleSessionExpired = (): boolean => {
  const lastActivity = Number(localStorage.getItem(LAST_ACTIVITY_KEY));

  return (!Number.isFinite(lastActivity) || lastActivity <= 0 || Date.now() - lastActivity >= IDLE_TIMEOUT_MS);
};

export function AuthProvider({ children, }: { children: React.ReactNode; }) {
  const [token, setToken] = useState<string | null>(localStorage.getItem("accessToken"));
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const isAuthenticated = Boolean(token && user);

  const saveAuthSession = useCallback(
    (accessToken: string, authUser: AuthUser) => {
      localStorage.setItem("accessToken", accessToken);
      setToken(accessToken);
      setUser(authUser);
    },
    []
  );

  const initializeActivity = useCallback(() => {
    const now = Date.now().toString();

    localStorage.setItem(LAST_ACTIVITY_KEY, now);
    localStorage.setItem(LAST_ACTIVITY_SYNC_KEY, now);
  }, []);

  const clearLocalSession = useCallback(() => {
    localStorage.removeItem("accessToken");
    localStorage.removeItem(LAST_ACTIVITY_KEY);
    localStorage.removeItem(LAST_ACTIVITY_SYNC_KEY);

    setToken(null);
    setUser(null);
  }, []);

  const logout = useCallback(() => {
    const currentToken = localStorage.getItem("accessToken");

    clearLocalSession();

    if (currentToken) {
      void authService.logout(currentToken).catch(() => {
        console.warn("No fue posible notificar el cierre de sesión al servidor.");
      });
    }
  }, [clearLocalSession]);

  const login = useCallback(
    async (data: LoginRequest) => {

      const response = await authService.login(data);

      if (!response.isSuccess || !response.result) {
        throw new Error(response.Message || "No se pudo iniciar sesión.");
      }

      initializeActivity();
      saveAuthSession(response.result.accessToken, response.result.user);
    },
    [initializeActivity, saveAuthSession]
  );

  const intranetAccess = useCallback(
    async (data: IntranetAccess) => {

      const response = await authService.intranetAccess(data.userLogin, data.ts, data.sig);

      if (!response.isSuccess || !response.result) {
        throw new Error(response.Message || "No se pudo validar el acceso desde intranet.");
      }

      initializeActivity();
      saveAuthSession(response.result.accessToken, response.result.user);
    },
    [initializeActivity, saveAuthSession]
  );

  const hasPermission = useCallback(
    (path: string) => {

      if (path === "/") return true;

      return (
        user?.menuOptions.some(
          (item) =>
            item.statusMenuOption &&
            item.pathMenuOption === path
        ) ?? false
      );
    },
    [user]
  );

  useEffect(() => {

    let cancelled = false;

    const loadCurrentUser = async () => {

      const storedToken = localStorage.getItem("accessToken");

      if (!storedToken) {
        setLoadingAuth(false);
        return;
      }

      if (hasIdleSessionExpired()) {
        logout();
        setLoadingAuth(false);
        return;
      }

      try {
        const response = await authService.me();

        if (cancelled || localStorage.getItem("accessToken") !== storedToken) {
          return;
        }

        if (!response.isSuccess || !response.result) {
          clearLocalSession();
          return;
        }

        if (hasIdleSessionExpired()) {
          logout();
          return;
        }

        saveAuthSession(response.result.accessToken, response.result.user);
      } catch {

        if (!cancelled && localStorage.getItem("accessToken") === storedToken) {
          clearLocalSession();
        }

      } finally {

        if (!cancelled) {
          setLoadingAuth(false);
        }
      }
    };

    void loadCurrentUser();

    return () => {
      cancelled = true;
    };

  }, [logout, clearLocalSession, saveAuthSession]);

  useEffect(() => {

    const handleSessionExpired = () => {
      clearLocalSession();
    };

    window.addEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);

    return () => {
      window.removeEventListener(SESSION_EXPIRED_EVENT, handleSessionExpired);
    };

  }, [clearLocalSession]);

  useEffect(() => {
    const handleTokenChange = (event: StorageEvent) => {

      if (event.key !== "accessToken" && event.key !== null) {
        return;
      }

      const currentToken = localStorage.getItem("accessToken");

      if (!currentToken) {
        setToken(null);
        setUser(null);
        return;
      }

      if (currentToken !== token) {
        window.location.reload();
      }
    };

    window.addEventListener("storage", handleTokenChange);

    return () => {
      window.removeEventListener("storage", handleTokenChange);
    };

  }, [token]);

  useEffect(() => {

    if (!isAuthenticated || !token) return;

    let timeoutId: ReturnType<typeof setTimeout>;
    let syncing = false;
    let disposed = false;

    const checkInactivity = () => {

      clearTimeout(timeoutId);

      if (disposed || localStorage.getItem("accessToken") !== token) {
        return;
      }

      if (hasIdleSessionExpired()) {
        logout();
        return;
      }

      const lastActivity = Number(localStorage.getItem(LAST_ACTIVITY_KEY));
      const remainingTime = IDLE_TIMEOUT_MS - (Date.now() - lastActivity);

      timeoutId = setTimeout(checkInactivity, Math.max(remainingTime, 0));
    };

    const syncActivity = async () => {

      if (disposed || syncing || localStorage.getItem("accessToken") !== token) {
        return;
      }

      const lastSync = Number(localStorage.getItem(LAST_ACTIVITY_SYNC_KEY));

      if (Date.now() - lastSync < ACTIVITY_INTERVAL_MS) {
        return;
      }

      syncing = true;

      const sentAt = Date.now();

      try {
        await authService.activity(token);

        if (!disposed && localStorage.getItem("accessToken") === token) {
          localStorage.setItem(
            LAST_ACTIVITY_SYNC_KEY,
            Math.max(
              sentAt,
              Number(
                localStorage.getItem(LAST_ACTIVITY_SYNC_KEY)
              )
            ).toString()
          );
        }

      } catch {
        console.warn("No fue posible sincronizar la actividad.");
      } finally {
        syncing = false;
      }
    };

    const registerActivity = (event: Event) => {

      if (!event.isTrusted) return;

      if (disposed || localStorage.getItem("accessToken") !== token) {
        return;
      }

      if (hasIdleSessionExpired()) {
        logout();
        return;
      }

      localStorage.setItem(LAST_ACTIVITY_KEY, Date.now().toString());

      checkInactivity();

      void syncActivity();
    };

    const handleStorage = (event: StorageEvent) => {

      if (event.key === LAST_ACTIVITY_KEY) {
        checkInactivity();
      }
    };

    const events = [
      "mousemove",
      "mousedown",
      "keydown",
      "scroll",
      "touchstart",
    ];

    events.forEach((event) => {
      window.addEventListener(
        event,
        registerActivity,
        true
      );
    });

    window.addEventListener("focus", checkInactivity);
    window.addEventListener("storage", handleStorage);

    document.addEventListener("visibilitychange", checkInactivity);

    checkInactivity();

    return () => {

      disposed = true;

      clearTimeout(timeoutId);

      events.forEach((event) => {
        window.removeEventListener(
          event,
          registerActivity,
          true
        );
      });

      window.removeEventListener("focus", checkInactivity);
      window.removeEventListener("storage", handleStorage);

      document.removeEventListener("visibilitychange", checkInactivity);
    };

  }, [isAuthenticated, token, logout]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      token,
      loadingAuth,
      isAuthenticated,
      login,
      intranetAccess,
      logout,
      hasPermission,
    }),
    [
      user,
      token,
      loadingAuth,
      isAuthenticated,
      login,
      intranetAccess,
      logout,
      hasPermission,
    ]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuth debe usarse dentro de AuthProvider.");
  }

  return context;
}