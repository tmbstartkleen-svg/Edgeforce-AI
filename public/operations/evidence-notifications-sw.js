/* Scoped local notification support. No push subscription, fetch handler or background polling. */
self.addEventListener('notificationclick',event=>{
 if(event.notification.tag!=='edgeforce-evidence-status'&&event.notification.tag!=='edgeforce-device-test')return;
 event.notification.close();
 // Deliberately do not open a page or propagate credentials from notifications.
});
