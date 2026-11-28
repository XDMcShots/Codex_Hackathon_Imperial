export type AuthProvider = "demo" | "clerk";

export type CurrentPrincipal = Readonly<{
  id: string;
  displayName: string;
  avatarKey: string;
  fictional: boolean;
  authProvider: AuthProvider;
  connectionCode: string | null;
  sessionExpiresAt: string | null;
  availableActions: readonly ["sign_out"];
}>;

export type CurrentSession = Readonly<{
  sessionId: string;
  principal: CurrentPrincipal;
  /** Original verified request-token expiry in milliseconds; demo uses DB validity. */
  authenticationExpiresAt: number | null;
}>;
