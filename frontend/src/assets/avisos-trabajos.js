// Publica avisos locales de la pestaña que termina el trabajo.
self.addEventListener('message', evento => {
  const { tipo, id, titulo, cuerpo } = evento.data ?? {};
  if (tipo !== 'trabajo-finalizado' || !evento.source?.id
      || typeof id !== 'string' || typeof titulo !== 'string' || typeof cuerpo !== 'string') return;
  evento.waitUntil(self.registration.showNotification(titulo, {
    body: cuerpo,
    tag: id,
    data: { cliente: evento.source.id },
  }));
});

self.addEventListener('notificationclick', evento => {
  evento.notification.close();
  evento.waitUntil((async () => {
    const cliente = await self.clients.get(evento.notification.data?.cliente);
    if (cliente?.type === 'window') {
      await cliente.focus();
      cliente.postMessage('abrir-trabajos');
    }
  })());
});
