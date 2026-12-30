-- Runs the snapshot cleanup once a day. Storage objects have to be deleted
-- through the Storage API, so the job only calls the app, which holds the
-- retention policy.
--
-- Needs two Vault secrets, without which the job does nothing:
--   snapshot_cleanup_url     https://<app host>/api/cron/snapshot-cleanup
--   snapshot_cleanup_secret  the app's CRON_SECRET

create extension if not exists pg_cron;
create extension if not exists pg_net;

create index if not exists idx_checks_stored_snapshots
  on public.checks (created_at) where snapshot_path is not null;

-- Scheduling under an existing job name replaces that job.
select cron.schedule(
  'snapshot-cleanup',
  '17 3 * * *',
  $job$
  select net.http_post(
    url := endpoint.decrypted_secret,
    headers := jsonb_build_object('Authorization', 'Bearer ' || secret.decrypted_secret),
    timeout_milliseconds := 60000
  )
  from vault.decrypted_secrets as endpoint,
       vault.decrypted_secrets as secret
  where endpoint.name = 'snapshot_cleanup_url'
    and secret.name = 'snapshot_cleanup_secret';
  $job$
);
