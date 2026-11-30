const destination = new URL('https://bahamas-worker.danieel-dno.workers.dev/');
destination.searchParams.set('site', new URL('index.html', location.href).href);
destination.searchParams.set('login', '1');
location.replace(destination.href);
