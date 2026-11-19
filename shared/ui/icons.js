export const ICONS = {
  home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  pin: '<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  route: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h2a4 4 0 0 0 4-4v-4a4 4 0 0 1 4-4"/>',
  wallet: '<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 9h18m-5 5h.01"/>',
  grid: '<rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="5" rx="2"/><rect x="13" y="10" width="8" height="11" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/>',
  shuffle: '<path d="m16 3 4 4-4 4m4-4h-3a5 5 0 0 0-4 2l-2 2a5 5 0 0 1-4 2H4m12 4 4-4-4-4m4 4h-3a5 5 0 0 1-4-2l-2-2a5 5 0 0 0-4-2H4"/>',
  alert: '<path d="m10.3 4.3-7 12A2 2 0 0 0 5 19h14a2 2 0 0 0 1.7-2.7l-7-12a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4m0 3h.01"/>',
  flask: '<path d="M9 3h6m-5 0v7l-5.7 8.6A1.6 1.6 0 0 0 5.7 21h12.6a1.6 1.6 0 0 0 1.4-2.4L14 10V3m-6 12h12"/>',
  bolt: '<path d="m13 2-3 8h7L9 22l2-9H5l8-11Z"/>',
  bike: '<circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="m6 17 4-7h4l4 7m-8-7-2-3H5m7 3 2-3h3"/>',
  plug: '<path d="M12 22v-5m-5-7V3m10 7V3M5 10h14v2a7 7 0 0 1-14 0z"/>',
  parking: '<path d="M6 21V3h7a5 5 0 0 1 0 10H6"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  close: '<path d="m18 6-12 12M6 6l12 12"/>',
  leaf: '<path d="M20 4c-9 0-15 4-15 11a5 5 0 0 0 5 5c7 0 11-6 10-16Z"/><path d="M5 20c3-5 6-7 11-10"/>',
};

export function icon(name, className = "") {
  return `<svg class="icon ${className}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
}
