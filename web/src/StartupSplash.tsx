export function StartupSplash({ error }: { error?: string }) {
  return <div className="startup-splash" role="status" aria-label="Rinowa">
    <img src="/rinowa/app/rinowa-icon-192-v2.png" width="68" height="68" alt=""/>
    {error && <p role="alert">{error}</p>}
  </div>;
}
