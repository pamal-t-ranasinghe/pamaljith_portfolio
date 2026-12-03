---
title: CGI, FastCGI and PHP-FPM, explained
description: How Nginx and PHP actually talk to each other, shown step by step with animations. No jargon, just what happens to a request.
date: 2026-12-03
---

If you have ever deployed a PHP site, you have seen words like **CGI**, **FastCGI** and **PHP-FPM** in a tutorial and copied the config without really knowing what they mean. That is fine. Most of us start that way. By the end of this article you will know why PHP-FPM exists, what `pm.max_children` really controls, and why your server sometimes feels slow even when the code is fine.

## First, a problem: Nginx cannot run PHP

Here is something that surprises many beginners. Nginx (and Apache, in its default setup) is a very good **file server**. Ask it for `logo.png` and it hands you the file. Ask it for `index.php` and, with no extra setup, it will happily send you the **source code as plain text**.

Nginx simply does not know what PHP is. Somebody else has to run the PHP code, and Nginx has to hand the request over. The rules for how that handover works are what CGI and FastCGI are about.

## A kitchen story

Imagine a restaurant.

- **Nginx** is the waiter. He takes your order and brings back the food.
- **PHP** is the chef who actually cooks.

Now there are two ways to run this kitchen.

**Way one (CGI).** Every time an order comes in, the waiter hires a brand-new chef. The chef walks in, unpacks his knives, reads the recipe book, heats the stove, cooks one dish, and then leaves forever. The next order? Hire another chef, unpack everything again.

**Way two (FastCGI).** The restaurant keeps a few chefs standing in the kitchen all day. They are ready, the stove is hot, the knives are out. The waiter passes an order to a free chef, the chef cooks, and then waits for the next one.

You already know which restaurant is faster. Let us see the same thing with real software.

## CGI: one new process for every request

**CGI** stands for Common Gateway Interface. It is a very old and very simple agreement: *the web server runs a program, gives it the request details, and sends back whatever the program prints.*

Watch what happens for each request:

<figure class="anim">
  <img src="../../../images/blog/cgi-how-it-works.gif" alt="Animation of CGI: a request reaches Nginx, Nginx starts a new PHP process, PHP boots, runs the script, replies, and the process is destroyed. The next request does the same." width="800" height="420" loading="lazy">
  <figcaption>CGI: every request gets its own brand-new PHP process, which is destroyed afterwards.</figcaption>
</figure>

In words:

1. A request arrives at Nginx.
2. Nginx starts a **new PHP process** (`php-cgi`) just for this one request.
3. PHP has to **boot from scratch**: read `php.ini`, load every extension, set everything up.
4. Your script finally runs.
5. The response goes back to the browser.
6. The process is **destroyed**. The next request starts at step 2 again.

How does Nginx pass the request details to the program? Through environment variables such as `REQUEST_METHOD`, `QUERY_STRING` and `SCRIPT_FILENAME`, and the request body goes in through standard input. The program prints the answer, and Nginx reads it.

CGI has one big advantage: it is simple and well isolated. If a request crashes, nothing else is affected. But look at the animation again. The orange bar is **work that is repeated for every single visitor**. For a small script, booting PHP can cost more time than running your code. With many visitors, this adds up quickly, and that is why CGI is almost never used for PHP websites today.

## FastCGI: keep the chefs in the kitchen

**FastCGI** keeps the same basic idea (the web server hands the request to PHP and gets an answer back) but fixes the wasteful part. The PHP processes are **long-running**. They start once, and then handle request after request.

<figure class="anim">
  <img src="../../../images/blog/fastcgi-how-it-works.gif" alt="Animation of FastCGI: three PHP workers are already running. Nginx hands requests to idle workers over a socket. Workers finish and go back to waiting, and worker 1 is reused for a later request." width="800" height="420" loading="lazy">
  <figcaption>FastCGI: the workers are already booted, so each request skips the startup cost.</figcaption>
</figure>

Two things changed compared with CGI:

- **The workers stay alive.** PHP is booted once, extensions are loaded once, and OPcache can keep your compiled code in memory. A request only pays for running your script.
- **Nginx and the workers talk over a socket.** Instead of starting a program and reading its output, Nginx keeps a connection open to the workers (a TCP port like `127.0.0.1:9000`, or a Unix socket file) and speaks a small binary protocol over it. That protocol is FastCGI.

Notice the counter in the corner: *new PHP processes per request: 0*. That is the whole win.

There is one rule you should remember: **a worker handles only one request at a time.** While worker 1 is busy with request #1, it cannot take another. If you want to serve ten visitors at the same moment, you need ten workers. Which raises a question: who creates these workers, and who keeps them healthy?

## PHP-FPM: the manager of the kitchen

That is exactly the job of **PHP-FPM**, which stands for *FastCGI Process Manager*. It is a program that:

- starts a **master process** that reads your configuration,
- creates the **worker processes** (the chefs),
- listens on a socket for requests from Nginx,
- restarts workers that crash or get too old,
- and can grow or shrink the number of workers when traffic changes.

So the three words are not three competing things. They fit together:

- **CGI** is the old idea: start a program per request.
- **FastCGI** is the improved protocol: keep programs running and talk over a socket.
- **PHP-FPM** is the actual PHP program that implements FastCGI and manages the workers.

On your server you will see them as processes:

```bash
ps aux | grep php-fpm
# php-fpm: master process (/etc/php/8.3/fpm/php-fpm.conf)
# php-fpm: pool www
# php-fpm: pool www
# php-fpm: pool www
```

One master, and several workers inside a **pool**. A pool is simply a named group of workers with its own settings. Most servers have one pool called `www`, but you can have a separate pool for each website, each running as its own user, so one site cannot touch another site's files.

## What happens when every worker is busy?

This is the part that explains many "my site is slow" moments. The number of workers is limited by the `pm.max_children` setting. Let us say it is 2, and six requests arrive almost together:

<figure class="anim">
  <img src="../../../images/blog/php-fpm-busy-workers.gif" alt="Animation of a PHP-FPM pool with two workers and six requests. Two run immediately while four wait in line, and each waiting request takes a free worker in turn." width="800" height="420" loading="lazy">
  <figcaption>With two workers, only two requests run at once. The rest wait in line.</figcaption>
</figure>

Two requests run straight away. The other four **wait in line**. As soon as a worker finishes, the next request in the queue takes its place. Everybody gets served, but the ones at the back of the line waited, and the visitor experiences that as a slow page.

If the line grows too long, Nginx eventually gives up waiting and the visitor sees a **504 Gateway Timeout**. And if PHP-FPM is not running at all, or Nginx is pointed at the wrong socket, you get a **502 Bad Gateway**.

This is why choosing `pm.max_children` matters:

- **Too low:** requests queue up even though your server has spare memory.
- **Too high:** every worker uses memory, so too many of them can push your server into swap and make everything slower.

A good rule is to measure the average memory of one worker and divide the memory you can spare for PHP by that number. Do not forget to check whether a slow database query is the real reason workers are busy. More workers will not fix slow code.

## How the workers are started: static, dynamic, ondemand

PHP-FPM can manage the number of workers in three ways. This is the `pm` setting in your pool file:

- **static:** always keep exactly `pm.max_children` workers running. Predictable and fast, but uses memory even when it is quiet.
- **dynamic:** keep a few spare workers and add more when traffic increases, up to `pm.max_children`. This is the default and a good fit for most sites.
- **ondemand:** start with no workers, create them when requests arrive, and stop them after a period of inactivity. Good for small, rarely visited sites, but the first visitor after a quiet period waits a little longer.

```ini /etc/php/8.3/fpm/pool.d/www.conf
[www]
listen = /run/php/php8.3-fpm.sock
pm = dynamic
pm.max_children = 20
pm.start_servers = 4
pm.min_spare_servers = 2
pm.max_spare_servers = 6
pm.max_requests = 500
```

`pm.max_requests = 500` means each worker is restarted after serving 500 requests. It is a cheap way to protect yourself from slow memory leaks building up over time.

## The three at a glance

| | CGI | FastCGI | PHP-FPM |
|---|---|---|---|
| What is it? | An old interface | An improved protocol | A program that speaks FastCGI |
| PHP processes | New one per request | Long-running | Long-running, managed for you |
| Startup cost | Paid every request | Paid once | Paid once per worker |
| Talks to Nginx via | Environment variables and pipes | A socket | A socket |
| Used today? | Rarely | As the protocol | Yes, the standard choice |

## Quick recap

1. Nginx cannot run PHP, so it hands PHP requests to something that can.
2. **CGI** starts a new PHP process for every request. Simple, but slow because PHP boots every time.
3. **FastCGI** keeps workers running and talks to them over a socket, so the boot cost is paid once.
4. **PHP-FPM** is the program that runs and manages those workers. Each worker serves one request at a time.
5. When all workers are busy, requests wait in line. That is why `pm.max_children` matters.
