---
title: Tuning PHP-FPM and OPcache
description: How to size pm.max_children from real memory numbers, what to watch in the logs, and the OPcache settings that matter in production.
date: 2026-12-03
---

A default PHP-FPM setup works, but it is rarely right for your server. Two settings matter most: how many workers you run, and how PHP caches compiled code. This part shows how to choose both with measurements instead of guesses.

## Sizing pm.max_children

Each worker is a full PHP process with its own memory. Too few workers and requests queue up. Too many and the server runs out of memory and starts swapping, which is far worse.

The rule is simple:

```text
pm.max_children = memory available for PHP / average memory per worker
```

**Step 1: measure the average worker size.** Run this while the site is under normal traffic:

```bash
ps --no-headers -o rss -C php-fpm8.3 \
  | awk '{ sum += $1; n++ } END { printf "%d workers, %.0f MB average\n", n, sum/n/1024 }'
```

(The master process is included in the list, so treat the number as an estimate. Memory shared between workers is counted for each one, so the real total is slightly lower.)

**Step 2: decide how much memory PHP may use.** Take the server's RAM and subtract what the database, Nginx, the operating system and other services need.

**Step 3: divide.** On a 2 GB server where about 1 GB is left for PHP and workers average 60 MB, you get roughly 16 workers.

```ini pool.d/www.conf
pm = dynamic
pm.max_children = 16
pm.start_servers = 4
pm.min_spare_servers = 2
pm.max_spare_servers = 6
pm.max_requests = 500
```

Start a little below your calculated value and raise it while watching memory.

## Know when you hit the limit

When every worker is busy, PHP-FPM writes a warning like this to its log:

```text
WARNING: [pool www] server reached pm.max_children setting (16), consider raising it
```

Seeing this occasionally is fine. Seeing it constantly means requests are queuing. Before raising the number, check whether the real problem is slow requests: ten workers stuck waiting for a slow database query will not be helped by adding ten more.

Enable the status page to watch the pool live:

```ini pool.d/www.conf
pm.status_path = /fpm-status
```

Expose it in Nginx only to localhost or your own IP. It shows active and idle workers, the listen queue and the number of requests handled.

## OPcache: the biggest free speed-up

Without a cache, PHP reads and compiles your source files on every request. **OPcache** stores the compiled opcodes in shared memory, so all workers of a pool reuse them. It ships with PHP and is usually enabled by default for FPM, but its defaults are tuned for safety, not for production.

```ini /etc/php/8.3/fpm/conf.d/10-opcache.ini
opcache.enable=1
opcache.memory_consumption=256
opcache.interned_strings_buffer=16
opcache.max_accelerated_files=20000
opcache.validate_timestamps=0
```

What they mean:

- `memory_consumption`: megabytes of shared memory for compiled code. Large Laravel apps with many vendor files need more than the default.
- `interned_strings_buffer`: memory for strings shared between scripts.
- `max_accelerated_files`: how many files can be cached. Count your PHP files (`find . -name "*.php" | wc -l`) and set it above that number.
- `validate_timestamps=0`: do not check whether files changed on every request. This is fastest, but PHP will keep running the **old** code until you clear the cache.

That last point changes how you deploy. With `validate_timestamps=0`, reload PHP-FPM at the end of every deployment:

```bash
sudo systemctl reload php8.3-fpm
```

Leave `validate_timestamps=1` on development machines so your edits show up immediately.

One more detail: the command-line PHP has its own settings, and OPcache is off for it by default (`opcache.enable_cli`). That is normal, and it means `php artisan` commands do not benefit from the cache.

## Checking the result

Run a simple load test before and after a change, and compare latency and memory, not only the average but also the slowest requests:

```bash
# 200 requests, 10 at a time
ab -n 200 -c 10 https://example.com/
```

Change one setting at a time. If you change five things together, you will not know which one helped.

## Summary

Size `pm.max_children` from measured memory, watch the log for the max_children warning, and turn on a production-ready OPcache setup with a reload on every deploy. Together with the earlier parts, you now know the whole path of a request: the browser, Nginx, the FastCGI connection, a PHP-FPM worker, and the compiled code in OPcache.
