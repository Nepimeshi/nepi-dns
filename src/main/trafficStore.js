const fs = require('fs');
const path = require('path');

const MAX_DAYS = 365;
const MAX_HOURLY_DAYS = 7;
const MAX_APPS_PER_DAY = 50;

function formatDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function emptyDay() {
  return { dl: 0, ul: 0, apps: {} };
}

/**
 * Lightweight, memory-bounded persistent traffic history store.
 * Keeps up to 365 daily buckets and 7 days of 24-hour buckets in a single compact JSON file.
 */
class TrafficStore {
  constructor(userDataDir) {
    this.filePath = path.join(userDataDir, 'traffic-history.json');
    this.dirty = false;
    this.flushTimer = null;
    this.data = this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        return {
          totalDl: Number(parsed.totalDl) || 0,
          totalUl: Number(parsed.totalUl) || 0,
          days: parsed.days && typeof parsed.days === 'object' ? parsed.days : {},
          hourly: parsed.hourly && typeof parsed.hourly === 'object' ? parsed.hourly : {}
        };
      }
    } catch (err) {
      console.error('Failed to load traffic history:', err);
    }
    return { totalDl: 0, totalUl: 0, days: {}, hourly: {} };
  }

  prune() {
    const dayKeys = Object.keys(this.data.days).sort();
    if (dayKeys.length > MAX_DAYS) {
      for (const k of dayKeys.slice(0, dayKeys.length - MAX_DAYS)) {
        delete this.data.days[k];
      }
    }

    const hourKeys = Object.keys(this.data.hourly).sort();
    if (hourKeys.length > MAX_HOURLY_DAYS) {
      for (const k of hourKeys.slice(0, hourKeys.length - MAX_HOURLY_DAYS)) {
        delete this.data.hourly[k];
      }
    }
  }

  flush() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.dirty) return;
    try {
      this.prune();
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify(this.data), 'utf8');
      this.dirty = false;
    } catch (err) {
      console.error('Failed to save traffic history:', err);
    }
  }

  scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, 30000);
  }

  /**
   * Record incremental traffic deltas (called from existing stats poll — zero extra polling).
   * @param {number} dDl - bytes downloaded since last tick
   * @param {number} dUl - bytes uploaded since last tick
   * @param {Array<{name: string, dDl: number, dUl: number}>} perAppDeltas
   * @param {Date} [now]
   */
  recordDelta(dDl, dUl, perAppDeltas = [], now = new Date()) {
    const safeDl = Math.max(0, Math.round(Number(dDl) || 0));
    const safeUl = Math.max(0, Math.round(Number(dUl) || 0));
    if (safeDl === 0 && safeUl === 0 && (!perAppDeltas || perAppDeltas.length === 0)) return;

    const dayKey = formatDateKey(now);
    const hour = now.getHours();

    this.data.totalDl += safeDl;
    this.data.totalUl += safeUl;

    if (!this.data.days[dayKey]) {
      this.data.days[dayKey] = emptyDay();
    }
    const dayBucket = this.data.days[dayKey];
    dayBucket.dl += safeDl;
    dayBucket.ul += safeUl;

    if (!this.data.hourly[dayKey]) {
      this.data.hourly[dayKey] = Array.from({ length: 24 }, () => [0, 0]);
    }
    this.data.hourly[dayKey][hour][0] += safeDl;
    this.data.hourly[dayKey][hour][1] += safeUl;

    for (const item of perAppDeltas || []) {
      const name = item && item.name ? String(item.name).trim() : '';
      const aDl = Math.max(0, Math.round(Number(item.dDl) || 0));
      const aUl = Math.max(0, Math.round(Number(item.dUl) || 0));
      if (!name || (aDl === 0 && aUl === 0)) continue;
      if (!dayBucket.apps[name]) {
        dayBucket.apps[name] = [0, 0];
      }
      dayBucket.apps[name][0] += aDl;
      dayBucket.apps[name][1] += aUl;
    }

    // Keep per-day app list bounded to top MAX_APPS_PER_DAY
    const appEntries = Object.entries(dayBucket.apps);
    if (appEntries.length > MAX_APPS_PER_DAY) {
      appEntries.sort((a, b) => b[1][0] + b[1][1] - (a[1][0] + a[1][1]));
      dayBucket.apps = Object.fromEntries(appEntries.slice(0, MAX_APPS_PER_DAY));
    }

    this.dirty = true;
    this.scheduleFlush();
  }

  /**
   * Query aggregated traffic history for 'daily' | 'weekly' | 'monthly' with an integer offset
   * (0 = current period, -1 = previous period, etc.).
   */
  query(period = 'daily', offset = 0, refDate = new Date()) {
    const safeOffset = Math.min(0, parseInt(offset, 10) || 0);
    const base = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate());
    const series = [];
    const appTotals = new Map();
    let periodDl = 0;
    let periodUl = 0;
    let rangeLabel = '';

    const addAppsFromDay = (dayKey) => {
      const b = this.data.days[dayKey];
      if (!b || !b.apps) return;
      for (const [name, vals] of Object.entries(b.apps)) {
        const cur = appTotals.get(name) || [0, 0];
        cur[0] += vals[0] || 0;
        cur[1] += vals[1] || 0;
        appTotals.set(name, cur);
      }
    };

    if (period === 'daily') {
      base.setDate(base.getDate() + safeOffset);
      const dayKey = formatDateKey(base);
      const dayBucket = this.data.days[dayKey] || emptyDay();
      periodDl = dayBucket.dl;
      periodUl = dayBucket.ul;
      addAppsFromDay(dayKey);

      const hours = this.data.hourly[dayKey] || Array.from({ length: 24 }, () => [0, 0]);
      for (let h = 0; h < 24; h++) {
        series.push({
          label: `${String(h).padStart(2, '0')}:00`,
          dl: hours[h]?.[0] || 0,
          ul: hours[h]?.[1] || 0
        });
      }
      rangeLabel = base.toLocaleDateString('en-US', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
    } else if (period === 'weekly') {
      const end = new Date(base);
      end.setDate(end.getDate() + safeOffset * 7);
      const start = new Date(end);
      start.setDate(end.getDate() - 6);

      for (let i = 0; i < 7; i++) {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        const key = formatDateKey(d);
        const b = this.data.days[key] || emptyDay();
        periodDl += b.dl;
        periodUl += b.ul;
        addAppsFromDay(key);
        series.push({
          label: d.toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' }),
          dl: b.dl,
          ul: b.ul
        });
      }
      rangeLabel = `${start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
    } else {
      // monthly
      const target = new Date(base.getFullYear(), base.getMonth() + safeOffset, 1);
      const year = target.getFullYear();
      const month = target.getMonth();
      const daysInMonth = new Date(year, month + 1, 0).getDate();

      for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
        const d = new Date(year, month, dayNum);
        const key = formatDateKey(d);
        const b = this.data.days[key] || emptyDay();
        periodDl += b.dl;
        periodUl += b.ul;
        addAppsFromDay(key);
        series.push({
          label: String(dayNum),
          dl: b.dl,
          ul: b.ul
        });
      }
      rangeLabel = target.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    }

    // Also compute quick Today / This Week / This Month totals
    const todayKey = formatDateKey(refDate);
    const todayBucket = this.data.days[todayKey] || emptyDay();

    let weekDl = 0;
    let weekUl = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate() - i);
      const b = this.data.days[formatDateKey(d)];
      if (b) {
        weekDl += b.dl;
        weekUl += b.ul;
      }
    }

    let monthDl = 0;
    let monthUl = 0;
    const monthPrefix = `${refDate.getFullYear()}-${String(refDate.getMonth() + 1).padStart(2, '0')}-`;
    for (const [k, b] of Object.entries(this.data.days)) {
      if (k.startsWith(monthPrefix)) {
        monthDl += b.dl;
        monthUl += b.ul;
      }
    }

    const apps = Array.from(appTotals.entries())
      .map(([name, [dl, ul]]) => ({ name, dl, ul, total: dl + ul }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 30);

    return {
      period,
      offset: safeOffset,
      rangeLabel,
      periodDl,
      periodUl,
      allTimeDl: this.data.totalDl,
      allTimeUl: this.data.totalUl,
      summaries: {
        daily: { dl: todayBucket.dl, ul: todayBucket.ul },
        weekly: { dl: weekDl, ul: weekUl },
        monthly: { dl: monthDl, ul: monthUl }
      },
      series,
      apps
    };
  }
}

module.exports = { TrafficStore, formatDateKey };
