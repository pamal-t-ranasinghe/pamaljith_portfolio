---
title: PHP-FPM explained: master, workers and pools
description: How PHP-FPM manages worker processes, what a pool is, and how the static, dynamic and ondemand process managers differ.
date: 2026-12-03
---

**PHP-FPM** (FastCGI Process Manager) is the standard way to run PHP for the web. It is a FastCGI server for PHP with a manager that starts, monitors and recycles worker processes. This part explains its building blocks.

## Master and workers

When PHP-FPM starts, it creates one **master process** and several **worker (child) processes**.

- The master reads the configuration, opens the listening socket, starts workers, replaces workers that die, and responds to signals such as reload.
- Each worker waits for a connection from the web server, runs one request, then waits again.

You can see them with `ps`:

```bash
ps aux | grep php-fpm
# php-fpm: master process (/etc/php/8.3/fpm/php-fpm.conf)
# php-fpm: pool www
# php-fpm: pool www
```

## Pools

A **pool** is a group of workers with its own settings. Most servers have one pool called `www`, but you can define several, and each can have:

- its own listening socket or port,
- its own Unix user and group,
- its own process manager settings,
- its own `php.ini` overrides.

This is useful on a server hosting several sites. Each site gets its own pool running as its own user, so one site cannot read another site's files, and a traffic spike on one site cannot use up every worker.

On Debian and Ubuntu, pool files live in `/etc/php/8.3/fpm/pool.d/`. A minimal pool looks like this:

```ini /etc/php/8.3/fpm/pool.d/www.conf
[www]
user = www-data
group = www-data
listen = /run/php/php8.3-fpm.sock
listen.owner = www-data
listen.group = www-data

pm = dynamic
pm.max_children = 20
pm.start_servers = 4
pm.min_spare_servers = 2
pm.max_spare_servers = 6
pm.max_requests = 500
```

## The three process manager modes

The `pm` setting decides how many workers exist at any moment.

**static.** A fixed number of workers, `pm.max_children`, always running. Predictable and fast to respond because nothing needs to start, but it uses memory even when idle. A good fit for busy servers with steady traffic.

**dynamic.** The pool keeps between `pm.min_spare_servers` and `pm.max_spare_servers` idle workers, starts with `pm.start_servers`, and never goes above `pm.max_children`. This is the default and a sensible choice for most sites.

**ondemand.** No workers at start. They are created when requests arrive and stop after `pm.process_idle_timeout` of inactivity. It saves memory on rarely used sites, but the first request after a quiet period is slower.

## Settings worth knowing

- `pm.max_children`: the hard ceiling on workers, and therefore on how many requests run at the same time. If all workers are busy, new requests wait in the queue. We size this properly in [part 5](../05-tuning-php-fpm-and-opcache/index.html).
- `pm.max_requests`: restart a worker after this many requests. It is a safety net against slow memory growth in long-running workers.
- `request_terminate_timeout`: kill a request that runs too long.
- `pm.status_path`: expose a status page with active and idle workers, the queue length and more.
- `slowlog` with `request_slowlog_timeout`: write a stack trace of any request that takes longer than the timeout, which is very handy for finding slow code.

## Daily commands

```bash
# check the configuration for mistakes
php-fpm8.3 -t

# apply changes gracefully (workers finish current requests first)
sudo systemctl reload php8.3-fpm

# full restart (drops in-flight requests)
sudo systemctl restart php8.3-fpm
```

Prefer `reload` in production. It starts new workers with the new configuration and lets the old ones finish what they are doing.

## Summary

PHP-FPM is a master process that keeps pools of long-running workers, and each worker serves one request at a time. The pool settings decide how many workers you have and how they behave. Next, we connect a web server to it: [Nginx and PHP-FPM](../04-nginx-and-php-fpm/index.html).
