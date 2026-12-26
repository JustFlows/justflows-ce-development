# Background jobs and process roles

Justflows does background work in jobs: scheduled (cron) jobs such as the trash
purge, scheduled publishing and plugin schedules, and queued runs such as
webhook deliveries, image variants, plugin `ctx.jobs.enqueue` calls and
WordPress imports. By default every Justflows process serves requests and runs
jobs. On a busy installation, run jobs in a process of their own, so a large
import or a long plugin job never slows the processes that answer visitors.

## Process roles

`JF_PROCESS_ROLE` sets what one process does:

| Value          | Serves requests | Runs jobs | Use                                                       |
| -------------- | --------------- | --------- | --------------------------------------------------------- |
| `all` (unset)  | Yes             | Yes       | A single process, as before                               |
| `web`          | Yes             | No        | Web processes when a separate jobs process runs the jobs   |
| `jobs`         | No              | Yes       | One or more processes that only run jobs                  |

An unknown value counts as `all`, with a warning in the log, so a typo never
stops background work.

A **web** process still queues runs and lists every job under Admin →
Settings → Developer → Diagnostics, where the job scheduler then shows
**In a jobs process**. It never starts a job, so a web-only installation
needs at least one jobs process, or nothing runs: no scheduled publishing, no
webhook deliveries, no plugin jobs.

A **jobs** process loads the app as a web process does (plugins and their jobs
included), runs jobs, and listens on no port. Start it next to the web
processes, from the same installation folder and with the same `.env`:

```bash
JF_PROCESS_ROLE=jobs node server.js
```

For example with systemd, next to the web service:

```ini
[Service]
WorkingDirectory=/var/www/justflows
Environment=JF_PROCESS_ROLE=jobs
ExecStart=/usr/bin/node server.js
Restart=always
```

Set `JF_PROCESS_ROLE=web` on the web service. Hosting panels that start the
app through Phusion Passenger or LiteSpeed (Plesk, cPanel) always run a web
process: leave the role unset there, or set `web` and start a jobs process
yourself. On stop (`SIGTERM`, `SIGINT`) a jobs process starts no new jobs and
waits up to 30 seconds for queued runs in progress; a run cut off after that is
queued again when its lease ends.

## Scheduled jobs run once

Every process that runs jobs plans each cron slot. Before a slot runs, the
process claims it in the control database (`job_cron_claims`, migration
`0076_job_cron_claims`): the first claim for a job and its due minute wins, and
every other process skips that slot. So two jobs processes, or several `all`
processes, run a scheduled job once per slot. Run all processes in the same
time zone, since slots follow the process clock. A run asked for by hand
(Retry in Diagnostics, or a job that runs once at boot) is never claimed. When
the claim cannot be written (the database is down), that slot is skipped and
the job runs at its next one. Claims are pruned after two days. Until the
migration has run, every process runs every slot, as before.

Queued runs already ran once across processes: each run is claimed with a
lease in `job_queue` (see [Plugins](PLUGINS.md)).

## WordPress imports

On an `all` process, a WordPress import runs in the process that received the
upload. On a `web` process, the upload stays in the import temp folder and the
import is queued: a jobs process picks it up, runs it in the site's context,
and removes the files when it ends. Progress, cancelling and the report work
the same in the admin. Because the files are handed over on disk, the jobs
process must run on the same machine as the web processes, with the same temp
folder (`TMPDIR`; mind systemd's `PrivateTmp=`). An import no jobs process
takes within an hour fails as interrupted. A preview (dry run) always runs in
the web process, since it answers at once.
