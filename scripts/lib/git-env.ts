/**
 * A caller's git redirection must not reach a gate that inspects this checkout.
 *
 * Lefthook exports `GIT_DIR` (and a linked worktree adds its own) to the hook's
 * child processes. A fixture test or a gate that runs `git` would then read the
 * real repository instead of the directory it was given.
 */
export function gitEnv(): NodeJS.ProcessEnv {
  const redirected =
    /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX|NAMESPACE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/;
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (redirected.test(key)) delete env[key];
  }
  return env;
}
