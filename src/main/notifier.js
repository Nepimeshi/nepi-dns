const { Notification } = require('electron');

/**
 * Native desktop notification manager for VPN connection lifecycle events.
 * Works on Windows and Linux via Electron's Notification API, with deduplication
 * and distinction between intentional disconnects and unexpected drops.
 */
class ConnectionNotifier {
  constructor(iconPath, isEnabledFn) {
    this.iconPath = iconPath;
    this.isEnabledFn = isEnabledFn;
    this.lastEventKey = null;
    this.lastSentAt = 0;
    this.hadUnexpectedDrop = false;
  }

  send(eventType, title, body) {
    if (typeof this.isEnabledFn === 'function' && !this.isEnabledFn()) return false;
    if (typeof Notification === 'undefined' || !Notification.isSupported()) return false;

    const now = Date.now();
    const key = `${eventType}:${body}`;
    // Prevent duplicate notifications within 3 seconds
    if (this.lastEventKey === key && now - this.lastSentAt < 3000) {
      return false;
    }
    this.lastEventKey = key;
    this.lastSentAt = now;

    try {
      const n = new Notification({
        title,
        body,
        icon: this.iconPath || undefined,
        silent: false
      });
      n.show();
      return true;
    } catch {
      return false;
    }
  }

  onConnected(serverName, { isAutoApply = false } = {}) {
    if (isAutoApply) return false;
    if (this.hadUnexpectedDrop) {
      this.hadUnexpectedDrop = false;
      return this.send(
        'reconnected',
        'Nepi DNS Reconnected',
        `VPN connection restored to ${serverName || 'server'}.`
      );
    }
    return this.send(
      'connected',
      'Nepi DNS Connected',
      `Connected to ${serverName || 'server'}.`
    );
  }

  onIntentionalDisconnect() {
    this.hadUnexpectedDrop = false;
    return this.send(
      'disconnected',
      'Nepi DNS Disconnected',
      'VPN connection closed.'
    );
  }

  onUnexpectedDrop(serverName) {
    this.hadUnexpectedDrop = true;
    return this.send(
      'dropped',
      'Nepi DNS Connection Lost',
      `Connection to ${serverName || 'server'} dropped unexpectedly.`
    );
  }
}

module.exports = { ConnectionNotifier };
