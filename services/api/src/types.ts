// Hono app types shared by every route module.
export type AppEnv = {
  Bindings: Env;
  Variables: {
    /** Neon Auth user id (JWT `sub`), set by requireAuth. */
    userId: string;
  };
};
