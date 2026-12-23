export function StartupSplash({ error }: { error?: string }) {
  return <div className="startup-splash" role="status" aria-label="Rinowa">
    <img src="/app/rinowa-icon-192-v2.png" width="68" height="68" alt=""/>
    {!error && <span className="startup-spinner" aria-hidden="true"/>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
