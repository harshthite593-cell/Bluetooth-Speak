import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import React, { createContext, useCallback, useContext, useEffect, useState } from "react";

const AUTH_TOKEN_KEY = "typetalk_auth_token";
const AUTH_USER_KEY = "typetalk_auth_user";
const GUEST_KEY = "typetalk_is_guest";
const PROFILE_KEY = "typetalk_profile";
const PHOTO_KEY = "typetalk_profile_photo";
const PROFILE_SEEN_KEY = "typetalk_profile_seen";

// Build the API base URL. EXPO_PUBLIC_DOMAIN is injected by the dev script.
const domain = process.env["EXPO_PUBLIC_DOMAIN"];
const configuredApi = process.env["EXPO_PUBLIC_API_BASE_URL"];
// On a physical device localhost points at the device, not the development
// machine. Expo exposes the packager host so local development can reach the API.
const expoHost = Constants.expoConfig?.hostUri?.split(":")[0];
const API_BASE = (domain ? `https://${domain}/api` : configuredApi)
  ?? (expoHost ? `http://${expoHost}:8080/api` : "http://localhost:8080/api");

async function request(path: string, options: RequestInit = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    return await fetch(`${API_BASE}${path}`, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function readResponse(response: Response): Promise<Record<string, any>> {
  const text = await response.text();
  try { return text ? JSON.parse(text) : {}; }
  catch { return { error: `Server returned an invalid response (${response.status})` }; }
}

export { API_BASE };

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

export interface UserProfile {
  name: string;
  age: number;
  gender: string;
  birthDate: string;
  bio?: string;
}

interface AuthState {
  user: AuthUser | null;
  token: string | null;
  isGuest: boolean;
  profile: UserProfile | null;
  profileSeen: boolean;
  loading: boolean;
}

interface AuthContextValue extends AuthState {
  login: (email: string, password: string) => Promise<string | null>;
  register: (name: string, email: string, password: string) => Promise<string | null>;
  continueAsGuest: () => Promise<void>;
  updateProfile: (profile: UserProfile) => Promise<string | null>;
  skipProfile: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<AuthState>({
    user: null, token: null, isGuest: false, profile: null, profileSeen: false, loading: true,
  });

  useEffect(() => {
    (async () => {
      try {
        const [token, userRaw, guestRaw, profileRaw, seenRaw] = await Promise.all([
          AsyncStorage.getItem(AUTH_TOKEN_KEY),
          AsyncStorage.getItem(AUTH_USER_KEY),
          AsyncStorage.getItem(GUEST_KEY),
          AsyncStorage.getItem(PROFILE_KEY),
          AsyncStorage.getItem(PROFILE_SEEN_KEY),
        ]);
        const profile: UserProfile | null = profileRaw ? JSON.parse(profileRaw) : null;
        const profileSeen = seenRaw === "true" || !!profile;
        if (token && userRaw) {
          setState({ user: JSON.parse(userRaw) as AuthUser, token, isGuest: false, profile, profileSeen, loading: false });
        } else if (guestRaw === "true") {
          setState({ user: null, token: null, isGuest: true, profile, profileSeen, loading: false });
        } else {
          setState({ user: null, token: null, isGuest: false, profile: null, profileSeen: false, loading: false });
        }
      } catch {
        setState({ user: null, token: null, isGuest: false, profile: null, profileSeen: false, loading: false });
      }
    })();
  }, []);

  const persistAuth = useCallback(async (token: string, user: AuthUser) => {
    await Promise.all([
      AsyncStorage.setItem(AUTH_TOKEN_KEY, token),
      AsyncStorage.setItem(AUTH_USER_KEY, JSON.stringify(user)),
      AsyncStorage.removeItem(GUEST_KEY),
    ]);
    setState(prev => ({ ...prev, user, token, isGuest: false, loading: false }));
  }, []);

  const login = useCallback(async (email: string, password: string): Promise<string | null> => {
    try {
      const res = await request(`/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await readResponse(res) as { token?: string; user?: AuthUser; profile?: UserProfile; error?: string };
      if (!res.ok) return data.error ?? "Login failed";
      const profile: UserProfile | null = data.profile ?? null;
      if (profile) await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
      await persistAuth(data.token!, data.user!);
      setState(prev => ({ ...prev, profile }));
      return null;
    } catch {
      return "Could not connect to server. Check your connection.";
    }
  }, [persistAuth]);

  const register = useCallback(async (name: string, email: string, password: string): Promise<string | null> => {
    try {
      const res = await request(`/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, password }),
      });
      const data = await readResponse(res) as { token?: string; user?: AuthUser; error?: string };
      if (!res.ok) return data.error ?? "Registration failed";
      await persistAuth(data.token!, data.user!);
      return null;
    } catch {
      return "Could not connect to server. Check your connection.";
    }
  }, [persistAuth]);

  const continueAsGuest = useCallback(async () => {
    await AsyncStorage.setItem(GUEST_KEY, "true");
    setState(prev => ({ ...prev, isGuest: true, loading: false }));
  }, []);

  const skipProfile = useCallback(async () => {
    await AsyncStorage.setItem(PROFILE_SEEN_KEY, "true");
    setState(prev => ({ ...prev, profileSeen: true }));
  }, []);

  const updateProfile = useCallback(async (profile: UserProfile): Promise<string | null> => {
    await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    await AsyncStorage.setItem(PROFILE_SEEN_KEY, "true");
    setState(prev => ({ ...prev, profile, profileSeen: true }));
    // Sync to server if authenticated
    const tokenRaw = await AsyncStorage.getItem(AUTH_TOKEN_KEY);
    if (tokenRaw) {
      try {
        await request(`/auth/profile`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${tokenRaw}` },
          body: JSON.stringify(profile),
        });
      } catch {
        // Ignore sync failures — local profile is saved
      }
    }
    return null;
  }, []);

  const logout = useCallback(async () => {
    await Promise.all([
      AsyncStorage.removeItem(AUTH_TOKEN_KEY),
      AsyncStorage.removeItem(AUTH_USER_KEY),
      AsyncStorage.removeItem(GUEST_KEY),
      AsyncStorage.removeItem(PROFILE_KEY),
      AsyncStorage.removeItem(PROFILE_SEEN_KEY),
    ]);
    setState({ user: null, token: null, isGuest: false, profile: null, profileSeen: false, loading: false });
  }, []);

  return (
    <AuthContext.Provider value={{ ...state, login, register, continueAsGuest, updateProfile, skipProfile, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
