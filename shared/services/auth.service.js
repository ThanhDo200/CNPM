import { apiRequest } from "/shared/services/api.client.js";

export async function restoreSession() {
  const result = await apiRequest("/auth/me");
  return result.user ? {
    id: result.user.id,
    email: result.user.email,
    displayName: result.user.displayName || result.user.display_name,
    role: result.user.role,
  } : null;
}

export async function signIn(email, password) {
  const result = await apiRequest("/auth/login", {
    method: "POST",
    body: { email, password },
  });
  return result.user;
}

export async function signUp(displayName, email, password) {
  const result = await apiRequest("/auth/register", {
    method: "POST",
    body: { displayName, email, password },
  });
  return result.user;
}

export function signOut() {
  return apiRequest("/auth/logout", { method: "POST" });
}
