"use strict";
// One page, two modes: customer (#/search, #/book, #/trips, #/trip/PNR) and admin (#/admin/...).
// Customer tabs call the public /api; admin tabs call /admin/api (Basic auth if ADMIN_PASSWORD is set).

// ------------------------------------------------------------------ helpers

const $ = (id) => document.getElementById(id);
const view = $("view");
const dialog = $("dialog");

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (n) => (n === null || n === undefined ? "—" : new Intl.NumberFormat("vi-VN").format(n) + " ₫");
const ts = (iso) =>
  iso ? new Date(iso).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric" }) : "—";
/** Flight times are airport-local ISO strings with offset: show them as written. */
const hm = (iso) => iso.slice(11, 16);
const ftime = (iso) => (iso ? `${hm(iso)} <span class="muted">${iso.slice(8, 10)}/${iso.slice(5, 7)}</span>` : "—");
const fdate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const hours = (min) => `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;
const todayVN = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const enc = encodeURIComponent;

async function request(url, body, method) {
  const res = await fetch(url, {
    method: method ?? (body ? "POST" : "GET"),
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message || `${res.status} ${res.statusText}`);
  return data;
}
const api = (path, body, method) => request(`api${path}`, body, method);
const adminApi = (path, body, method) => request(`admin/api${path}`, body, method);

let toastTimer;
function toast(msg, isError = false) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.toggle("bg-red-700", isError);
  el.classList.toggle("bg-slate-900", !isError);
  el.classList.replace("opacity-0", "opacity-100");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.replace("opacity-100", "opacity-0"), isError ? 6000 : 3000);
}
async function act(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg);
    return r;
  } catch (e) {
    toast(e.message, true);
    throw e;
  }
}

const GREEN = "bg-emerald-50 text-emerald-700", RED = "bg-red-50 text-red-700", BLUE = "bg-blue-50 text-blue-700", GRAY = "bg-slate-100 text-slate-500";
const BOOKING_STATUS = { CONFIRMED: ["Đã xác nhận", GREEN], CANCELLED: ["Đã huỷ", RED] };
const FLIGHT_STATUS = { SCHEDULED: ["Đúng lịch", GREEN], BOARDING: ["Đang lên máy bay", BLUE], DEPARTED: ["Đã cất cánh", GRAY], ARRIVED: ["Đã hạ cánh", GRAY] };
const CHANNEL = { MCP: "Trợ lý AI (MCP)", WEB: "Web", ADMIN: "Admin" };
const REFUND_RULE = {
  DEPARTED: "Chặng đã bay: không hoàn",
  REFUNDABLE: "Vé hoàn được: trừ phí hoàn; phí ghế, hành lý không hoàn",
  NON_REFUNDABLE: "Vé không hoàn: chỉ trả lại thuế và phí sân bay",
};
const PAX_TYPE = { ADT: "Người lớn", CHD: "Trẻ em", INF: "Em bé" };
const TITLES = { ADT: [["MR", "Ông (MR)"], ["MRS", "Bà (MRS)"], ["MS", "Cô (MS)"]], CHD: [["MSTR", "Bé trai (MSTR)"], ["MISS", "Bé gái (MISS)"]] };
TITLES.INF = TITLES.CHD;
const BAGGAGE = [0, 10, 15, 20, 30, 40];
const CABIN = { ECONOMY: "Phổ thông", BUSINESS: "Thương gia" };
const badge = (map, key) => {
  const [label, cls] = map[key] ?? [key, GRAY];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
};
const errorBox = (msg) => `<div class="bg-red-50 text-red-700 rounded-xl px-4 py-3 mb-4">${esc(msg)}</div>`;
const empty = (msg) => `<div class="py-6 text-center muted">${msg}</div>`;
const h1 = (text, extra = "") => `<div class="flex flex-wrap items-center gap-3 mb-4"><h1 class="text-xl font-semibold">${text}</h1>${extra}</div>`;
const opts = (pairs, sel) => pairs.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(sel) ? "selected" : ""}>${esc(l)}</option>`).join("");
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

let airportsCache, rulesCache;
const airports = async () => (airportsCache ??= (await api("/airports")).airports);
const rules = async () => (rulesCache ??= await api("/fare-rules"));
const airportOptions = (list, sel) => opts(list.map((a) => [a.code, `${a.code} · ${a.city}`]), sel);

// --------------------------------------------------------------- seat map

/**
 * One cabin as a grid. mine: seat -> label (seats picked in the form), booked: seat -> description
 * (admin: real bookings), blocked: seats the admin closed, fees: per-category fee for the chosen fare,
 * pickable: free (and blocked) seats are buttons.
 */
function seatGrid(c, { mine = new Map(), booked = new Map(), blocked = new Set(), fees, pickable = false } = {}) {
  const blocks = c.layout.split(" | ");
  const gap = `<span class="w-3 shrink-0"></span>`;
  const head = blocks.map((b) => [...b].map((l) => `<span class="w-7 shrink-0 text-center text-[10px] text-slate-400">${l}</span>`).join("")).join(gap);
  const rows = c.rows.map((r) => {
    const cells = blocks.map((b) =>
      [...b]
        .map((l) => {
          const id = `${r.row}${l}`;
          const xl = r.category === "EXTRA_LEGROOM" ? " seat-xl" : "";
          let cls = "seat-free", text = l, title = id, button = pickable;
          if (mine.has(id)) [cls, text, title] = ["seat-mine", mine.get(id), `${id} · đã chọn (bấm để bỏ)`];
          else if (booked.has(id)) [cls, title, button] = ["seat-booked", `${id} · ${booked.get(id)}`, true];
          else if (blocked.has(id)) [cls, text, title, button] = ["seat-blocked", "✕", `${id} · admin đã khoá (bấm để mở)`, pickable];
          else if (r.occupied.includes(l)) [cls, title, button] = ["seat-taken", `${id} · đã có người`, false];
          else if (fees) title += ` · ${fees[r.category] ? money(fees[r.category]) : "miễn phí"}`;
          else if (pickable && !fees) title += " · bấm để khoá";
          const tag = button ? "button" : "span";
          return `<${tag} ${button ? 'type="button"' : ""} class="seat ${cls}${xl}" data-seat="${id}" title="${esc(title)}">${esc(text)}</${tag}>`;
        })
        .join(""),
    );
    return `<div class="flex gap-1 items-center"><span class="w-6 shrink-0 text-right pr-1 text-[10px] text-slate-400">${r.row}</span>${cells.join(gap)}</div>`;
  });
  return `<div class="flex flex-col gap-1 overflow-x-auto pb-1"><div class="flex gap-1"><span class="w-6 shrink-0"></span>${head}</div>${rows.join("")}</div>`;
}

const legend = (items) =>
  `<div class="flex flex-wrap gap-x-4 gap-y-1 text-xs muted mt-3">${items.map(([cls, label]) => `<span class="flex items-center gap-1.5"><span class="seat ${cls} !w-4 !h-4"></span>${label}</span>`).join("")}</div>`;

const rowCategory = (cabin, seat) => cabin.rows.find((r) => r.row === parseInt(seat, 10))?.category ?? "STANDARD";

// ------------------------------------------------------------------- router

const CLIENT_TABS = [["#/search", "Tìm chuyến bay", "search"], ["#/trips", "Vé của tôi", "trips"]];
const ADMIN_TABS = [["#/admin/flights", "Chuyến bay", "flights"], ["#/admin/bookings", "Đặt chỗ", "bookings"], ["#/admin/system", "Hệ thống", "system"]];

const routes = [
  [/^\/?$/, "search", viewSearch],
  [/^\/search$/, "search", viewSearch],
  [/^\/book$/, "search", viewBook],
  [/^\/trips$/, "trips", viewTrips],
  [/^\/trip\/([A-Z0-9]{6})$/i, "trips", viewTrip],
  [/^\/admin\/?$/, "flights", viewAdminFlights],
  [/^\/admin\/flights$/, "flights", viewAdminFlights],
  [/^\/admin\/bookings$/, "bookings", viewAdminBookings],
  [/^\/admin\/booking\/([A-Z0-9]{6})$/i, "bookings", viewAdminBooking],
  [/^\/admin\/system$/, "system", viewAdminSystem],
];

function parseHash() {
  const [path, query = ""] = (location.hash.replace(/^#/, "") || "/").split("?");
  return { path, params: new URLSearchParams(query) };
}
function go(path, params) {
  const q = params ? new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v !== undefined && v !== null)).toString() : "";
  location.hash = `#${path}${q ? `?${q}` : ""}`;
}

async function render() {
  if (dialog.open) dialog.close();
  const { path, params } = parseHash();
  const mode = path.startsWith("/admin") ? "admin" : "client";
  const route = routes.find(([re]) => re.test(path));
  document.querySelectorAll("#modes a").forEach((a) => {
    const on = a.dataset.mode === mode;
    a.classList.toggle("bg-white", on);
    a.classList.toggle("!text-slate-900", on);
  });
  $("tabs").innerHTML = (mode === "admin" ? ADMIN_TABS : CLIENT_TABS)
    .map(([href, label, key]) => `<a href="${href}" class="px-3 py-1 rounded-md hover:no-underline ${route?.[1] === key ? "bg-slate-700 text-white" : "text-slate-300 hover:bg-slate-800"}">${label}</a>`)
    .join("");
  if (!route) return (view.innerHTML = errorBox("Không có trang này."));
  try {
    await route[2](params, ...path.match(route[0]).slice(1));
  } catch (e) {
    view.innerHTML = errorBox(e.message);
  }
}
window.addEventListener("hashchange", render);

// ============================================================ CUSTOMER MODE

// ------------------------------------------------------------ search flights

const SEARCH_KEYS = ["origin", "destination", "date", "trip", "ret", "adults", "children", "infants"];
const pick = (p, keys) => Object.fromEntries(keys.map((k) => [k, p.get(k) ?? ""]).filter(([, v]) => v !== ""));
const paxOf = (p) => ({ adults: p.get("adults") || "1", children: p.get("children") || "0", infants: p.get("infants") || "0" });

/** Flight number, airline and times: the left part of a flight row (customer and admin). */
function flightInfo(f, extra = "") {
  return `<div class="w-44">
      <div class="font-semibold">${esc(f.flightNumber)} ${extra}</div>
      <div class="text-xs muted">${esc(f.airline.name)} · ${esc(f.aircraft)}</div>
    </div>
    <div class="flex items-center gap-3 w-60">
      <div class="text-lg font-semibold">${hm(f.departureTime)}</div>
      <div class="flex-1 text-center text-xs muted border-b border-slate-300 pb-0.5">${hours(f.durationMinutes)} · bay thẳng</div>
      <div class="text-lg font-semibold">${hm(f.arrivalTime)}${f.arrivalTime.slice(0, 10) !== f.departureTime.slice(0, 10) ? `<sup class="text-xs muted">+1</sup>` : ""}</div>
    </div>`;
}
const flightRowCls = "flex flex-wrap items-center gap-4 py-3 border-t border-slate-200 first-of-type:border-t-0";

async function viewSearch(p) {
  const list = await airports();
  const q = { origin: "HAN", destination: "SGN", date: todayVN(), trip: "ow", ...paxOf(p), ...pick(p, SEARCH_KEYS) };
  const roundTrip = q.trip === "rt";
  if (roundTrip && (!q.ret || q.ret < q.date)) q.ret = q.date;
  const searching = p.has("origin") && p.has("destination") && p.has("date");
  const pax = paxOf(p);
  const nPax = Number(pax.adults) + Number(pax.children) + Number(pax.infants);
  const outId = p.get("outId"), outFare = p.get("outFare");

  let out, back, err;
  if (searching) {
    try {
      out = await api(`/flights?${new URLSearchParams({ origin: q.origin, destination: q.destination, date: q.date, ...pax })}`);
      if (roundTrip && outId) back = await api(`/flights?${new URLSearchParams({ origin: q.destination, destination: q.origin, date: q.ret, ...pax })}`);
    } catch (e) {
      err = e.message;
    }
  }
  const chosen = out && outId ? out.flights.find((f) => f.flightId === outId) : undefined;
  const base = { ...q, ...(roundTrip ? {} : { ret: undefined }) };

  let results = "";
  if (out && roundTrip && chosen) {
    const fare = chosen.fares.find((x) => x.fareCode === outFare);
    const minDep = Date.parse(chosen.arrivalTime) + 60 * 60e3;
    results = `
      <div class="card">
        <h2 class="h2">Chiều đi đã chọn</h2>
        <div class="${flightRowCls}">${flightInfo(chosen)}
          <div class="flex-1 text-right"><span class="muted">${esc(fare?.fareName ?? outFare)}</span> · <b>${money(fare?.totalPrice)}</b>
            <a class="btn ml-3" href="#/search?${new URLSearchParams(base)}">Đổi</a></div>
        </div>
      </div>
      ${legCard(back, "Bước 2/2 · Chiều về", nPax, base, (f) =>
        Date.parse(f.departureTime) < minDep ? "Phải cất cánh sau khi chiều đi hạ cánh ít nhất 60 phút" : (code) => `#/book?${new URLSearchParams({ flightId: outId, fare: outFare, retId: f.flightId, retFare: code, ...pax })}`,
      )}`;
  } else if (out) {
    results = legCard(out, roundTrip ? "Bước 1/2 · Chiều đi" : "", nPax, base, (f) => (code) =>
      roundTrip ? `#/search?${new URLSearchParams({ ...base, outId: f.flightId, outFare: code })}` : `#/book?${new URLSearchParams({ flightId: f.flightId, fare: code, ...pax })}`,
    );
  }

  view.innerHTML = `
    ${h1("Tìm chuyến bay")}
    <form id="search" class="card">
      <div class="flex gap-4 mb-3">
        <label class="flex items-center gap-1.5 cursor-pointer"><input type="radio" name="trip" value="ow" ${roundTrip ? "" : "checked"}> Một chiều</label>
        <label class="flex items-center gap-1.5 cursor-pointer"><input type="radio" name="trip" value="rt" ${roundTrip ? "checked" : ""}> Khứ hồi</label>
      </div>
      <div class="flex flex-wrap items-end gap-3">
        <label class="field">Điểm đi<select name="origin">${airportOptions(list, q.origin)}</select></label>
        <button type="button" class="btn" id="swap" title="Đổi chiều">⇄</button>
        <label class="field">Điểm đến<select name="destination">${airportOptions(list, q.destination)}</select></label>
        <label class="field">Ngày đi<input type="date" name="date" min="${todayVN()}" value="${esc(q.date)}" required></label>
        <label class="field ${roundTrip ? "" : "hidden"}" id="ret-field">Ngày về<input type="date" name="ret" min="${esc(q.date)}" value="${esc(q.ret ?? q.date)}" ${roundTrip ? "" : "disabled"}></label>
        <label class="field">Người lớn<select name="adults">${opts(range(1, 9).map((n) => [n, n]), pax.adults)}</select></label>
        <label class="field">Trẻ em 2–11<select name="children">${opts(range(0, 8).map((n) => [n, n]), pax.children)}</select></label>
        <label class="field">Em bé &lt;2<select name="infants">${opts(range(0, 4).map((n) => [n, n]), pax.infants)}</select></label>
        <button class="btn btn-primary">Tìm chuyến</button>
      </div>
    </form>
    ${err ? errorBox(err) : ""}
    ${results}`;

  const form = $("search");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    go("/search", Object.fromEntries(new FormData(form)));
  });
  form.addEventListener("change", (e) => {
    if (e.target.name === "trip") {
      const rt = form.trip.value === "rt";
      $("ret-field").classList.toggle("hidden", !rt);
      form.ret.disabled = !rt;
    }
    if (e.target.name === "date") {
      form.ret.min = form.date.value;
      if (form.ret.value < form.date.value) form.ret.value = form.date.value;
    }
  });
  $("swap").addEventListener("click", () => ([form.origin.value, form.destination.value] = [form.destination.value, form.origin.value]));
}

/** One leg's search result. linkFor(flight) gives fareCode -> href, or a string saying why the flight cannot be chosen. */
function legCard(data, step, nPax, q, linkFor) {
  return `<div class="card">
    <h2 class="h2">${step ? `<span class="text-blue-700">${step}:</span> ` : ""}${esc(data.origin)} → ${esc(data.destination)} · ${fdate(data.date)}
      <span class="muted font-normal">(${data.count} chuyến · ${nPax} khách)</span>
      ${data.peakPeriod ? `<span class="badge bg-amber-50 text-amber-800 ml-1">${esc(data.peakPeriod)}</span>` : ""}</h2>
    ${data.flights.length ? data.flights.map((f) => flightOffer(f, nPax, linkFor(f))).join("") : noFlights(data, q)}
  </div>`;
}

function flightOffer(f, nPax, link) {
  const fares =
    typeof link === "string"
      ? `<span class="muted">${esc(link)}</span>`
      : f.fares
          .map((x) =>
            x.available
              ? `<a class="btn !flex-col !items-start !py-1.5 text-left" href="${link(x.fareCode)}">
                  <span class="text-xs muted">${esc(x.fareName)} · ${x.checkedBaggageKg ? `${x.checkedBaggageKg} kg ký gửi` : "chỉ xách tay"}</span>
                  <span class="font-semibold text-blue-700">${money(x.pricePerAdult)}</span>
                  ${nPax > 1 ? `<span class="text-xs muted">Tổng ${money(x.totalPrice)}</span>` : ""}
                </a>`
              : `<span class="btn !flex-col !items-start !py-1.5 opacity-50 cursor-default"><span class="text-xs">${esc(x.fareName)}</span><span>Hết chỗ</span></span>`,
          )
          .join("");
  return `<div class="${flightRowCls}">${flightInfo(f)}<div class="flex flex-wrap gap-2 flex-1 justify-end">${fares}</div></div>`;
}

function noFlights(data, q) {
  const alts = (data.alternativeDates ?? []).map((d) => `<a href="#/search?${new URLSearchParams({ ...q, date: d })}">${fdate(d)}</a>`).join(", ");
  return empty(
    data.message?.startsWith("No direct")
      ? "Không có đường bay thẳng giữa hai sân bay này. Nội địa bay qua HAN, SGN hoặc DAD: hãy tìm từng chặng."
      : `Ngày này không còn chuyến đặt được.${alts ? ` Thử ngày: ${alts}` : ""}`,
  );
}

// ------------------------------------------------------------------- booking

async function viewBook(p) {
  if (!p.get("flightId")) return go("/search");
  const pax = { adults: Number(p.get("adults")) || 1, children: Number(p.get("children")) || 0, infants: Number(p.get("infants")) || 0 };
  const wanted = [[p.get("flightId"), p.get("fare")], ...(p.get("retId") ? [[p.get("retId"), p.get("retFare")]] : [])];
  const r = await rules();
  // One entry per leg: flight, seat map, bookable fares.
  const legs = await Promise.all(
    wanted.map(async ([id, fare]) => {
      const [f, map] = await Promise.all([api(`/flights/${enc(id)}?${new URLSearchParams(pax)}`), api(`/flights/${enc(id)}/seats`)]);
      const fares = f.fares.filter((x) => x.available);
      return { f, map, fares, fareCode: fares.some((x) => x.fareCode === fare) ? fare : fares[0]?.fareCode, seats: [] };
    }),
  );
  const rt = legs.length === 2;
  const LEG = rt ? ["Chiều đi", "Chiều về"] : ["Chuyến bay"];
  const f0 = legs[0].f;
  const back = `#/search?${new URLSearchParams({
    origin: f0.origin.code,
    destination: f0.destination.code,
    date: f0.departureTime.slice(0, 10),
    ...(rt ? { trip: "rt", ret: legs[1].f.departureTime.slice(0, 10) } : {}),
    ...pax,
  })}`;
  const flightCard = `
    <div class="card">
      ${legs
        .map(
          ({ f }, l) => `<div class="flex flex-wrap items-center gap-x-6 gap-y-2 ${l ? "border-t border-slate-200 mt-3 pt-3" : ""}">
            <div>${rt ? `<div class="text-xs font-medium text-blue-700">${LEG[l]}</div>` : ""}<div class="font-semibold">${esc(f.flightNumber)} · ${esc(f.origin.city)} → ${esc(f.destination.city)}</div>
              <div class="text-xs muted">${esc(f.airline.name)} · ${esc(f.aircraft)} · ${esc(f.origin.airport)} → ${esc(f.destination.airport)}</div></div>
            <div>${ftime(f.departureTime)} → ${ftime(f.arrivalTime)} <span class="muted">(${hours(f.durationMinutes)})</span></div>
            ${l === 0 ? `<a class="ml-auto" href="${back}">Đổi chuyến</a>` : ""}
          </div>`,
        )
        .join("")}
    </div>`;
  const bad = legs.findIndex((x) => !x.f.bookable || !x.fares.length);
  if (bad >= 0) {
    view.innerHTML = h1("Đặt vé") + flightCard + errorBox(`${LEG[bad]}: ${legs[bad].f.bookable ? "đã hết chỗ cho số khách đã chọn." : "đã đóng đặt chỗ."}`);
    return;
  }

  const intl = legs.some((x) => x.f.international);
  const types = [...Array(pax.adults).fill("ADT"), ...Array(pax.children).fill("CHD"), ...Array(pax.infants).fill("INF")];
  let active = 0; // passenger currently picking a seat
  let leg = 0; // leg whose seat map is shown
  const fare = (l) => legs[l].fares.find((x) => x.fareCode === legs[l].fareCode);
  const cabin = (l) => legs[l].map.cabins.find((c) => c.cabin === fare(l).cabin);
  const fees = (l) => cabin(l).seatFeesByFare[legs[l].fareCode] ?? {};
  const seatFee = (l, s) => (s ? fees(l)[rowCategory(cabin(l), s)] ?? 0 : 0);
  const bagFee = (l, kg) => (kg ? r.extraBaggagePackages[kg] * (legs[l].f.international ? 2 : 1) : 0);

  view.innerHTML = `
    ${h1(rt ? "Đặt vé khứ hồi" : "Đặt vé")}
    ${flightCard}
    <form id="booking" class="grid lg:grid-cols-[1fr_360px] gap-4 items-start">
      <div>
        <div class="card">
          <h2 class="h2">1. Loại vé</h2>
          ${legs
            .map(
              (x, l) => `${rt ? `<div class="text-xs font-medium text-blue-700 mb-1.5 ${l ? "mt-4" : ""}">${LEG[l]} · ${esc(x.f.flightNumber)} ${esc(x.f.origin.code)} → ${esc(x.f.destination.code)}</div>` : ""}
              <div class="grid sm:grid-cols-3 gap-2">${x.fares
                .map(
                  (o) => `<label class="flex gap-3 p-3 border border-slate-200 rounded-lg cursor-pointer has-[:checked]:border-blue-600 has-[:checked]:bg-blue-50">
                    <input type="radio" name="fare-${l}" value="${o.fareCode}" ${o.fareCode === x.fareCode ? "checked" : ""} class="mt-1">
                    <span class="flex flex-col gap-0.5">
                      <b>${esc(o.fareName)}</b>
                      <span class="text-xs muted">${CABIN[o.cabin]} · xách tay ${o.carryOnKg} kg · ký gửi ${o.checkedBaggageKg} kg · ${o.refundable ? "hoàn được" : "không hoàn"}</span>
                      <span>${money(o.totalPrice)} <span class="muted text-xs">${types.length > 1 ? `cho ${types.length} khách` : ""}</span></span>
                    </span>
                  </label>`,
                )
                .join("")}</div>`,
            )
            .join("")}
        </div>
        <div class="card">
          <h2 class="h2">2. Hành khách</h2>
          <p class="text-xs muted mb-3">${intl ? "Chặng quốc tế: mỗi khách cần hộ chiếu." : "Họ tên đúng như trên giấy tờ (có dấu cũng được, hệ thống tự bỏ dấu). Mỗi khách cần CCCD hoặc hộ chiếu."}${rt ? " Hành lý thêm áp dụng cho cả chiều đi và chiều về." : ""}</p>
          ${types.map((t, i) => paxCard(t, i, intl)).join("")}
        </div>
        <div class="card">
          <h2 class="h2">3. Liên hệ</h2>
          <div class="flex flex-wrap gap-3">
            <label class="field">Họ tên<input name="c_name" size="24"></label>
            <label class="field">Số điện thoại *<input name="c_phone" required placeholder="0901234567" size="14"></label>
            <label class="field">Email<input name="c_email" type="email" size="26"></label>
          </div>
        </div>
      </div>
      <div class="lg:sticky lg:top-20">
        <div class="card">
          <h2 class="h2">Chọn ghế <span class="font-normal muted">(tuỳ chọn)</span></h2>
          ${rt ? `<div class="flex bg-slate-100 rounded-lg p-0.5 mb-3" id="legs">${LEG.map((n, l) => `<button type="button" data-leg="${l}" class="flex-1 px-3 py-1 rounded-md text-sm cursor-pointer">${n}</button>`).join("")}</div>` : ""}
          <div id="seat-for" class="text-xs mb-3"></div>
          <div id="seatmap" class="max-h-[55vh] overflow-y-auto"></div>
        </div>
        <div class="card">
          <h2 class="h2">Tạm tính</h2>
          <div id="summary"></div>
          <button class="btn btn-primary w-full mt-3">Đặt vé</button>
          <p class="text-xs muted mt-2">Đặt xong là xác nhận và xuất vé ngay, không qua thanh toán.</p>
        </div>
      </div>
    </form>`;

  const form = $("booking");
  const card = (i) => form.querySelector(`[data-pax="${i}"]`);

  function refresh() {
    const mine = new Map(legs[leg].seats.flatMap((s, i) => (s ? [[s, String(i + 1)]] : [])));
    form.querySelectorAll("[data-leg]").forEach((b) => b.classList.toggle("bg-white", Number(b.dataset.leg) === leg));
    $("seatmap").innerHTML =
      seatGrid(cabin(leg), { mine, fees: fees(leg), pickable: true }) +
      legend([["seat-free", "Còn trống"], ["seat-taken", "Đã có người"], ["seat-mine", "Ghế bạn chọn"], ["seat-free seat-xl", "Hàng rộng chân"]]) +
      `<p class="text-xs muted mt-2">Phí ghế (${esc(fare(leg).fareName)}): thường ${money(fees(leg).STANDARD)}, phía trước ${money(fees(leg).PREFERRED)}, rộng chân ${money(fees(leg).EXTRA_LEGROOM)}.</p>`;
    $("seat-for").innerHTML =
      types[active] === "INF"
        ? ""
        : `Đang chọn ${rt ? `<b>${LEG[leg].toLowerCase()}</b> ` : ""}cho: <b>Hành khách ${active + 1}</b> <span class="muted">(${PAX_TYPE[types[active]]})</span>. Bấm ghế xanh để chọn.`;
    types.forEach((t, i) => {
      const el = card(i).querySelector("[data-seat-label]");
      if (!el) return;
      el.innerHTML = legs
        .map((x, l) => {
          const s = x.seats[i];
          const head = rt ? `${l ? "Về" : "Đi"}: ` : "Ghế ";
          return s ? `${head}<b>${s}</b> <span class="muted">${seatFee(l, s) ? money(seatFee(l, s)) : "miễn phí"}</span>` : `<span class="muted">${head}chưa chọn</span>`;
        })
        .join(" · ");
      card(i).classList.toggle("ring-2", i === active);
      card(i).classList.toggle("ring-blue-200", i === active);
    });
    const kgs = types.map((_, i) => Number(card(i).querySelector('[name="extraBaggageKg"]').value));
    const seatTotal = sum(legs.flatMap((x, l) => x.seats.map((s) => seatFee(l, s))));
    const bagTotal = sum(legs.flatMap((_, l) => kgs.map((kg) => bagFee(l, kg))));
    const fareTotal = sum(legs.map((_, l) => fare(l).totalPrice));
    const line = (label, v, strong) => `<div class="flex justify-between gap-3 py-1 ${strong ? "font-semibold border-t border-slate-200 mt-1 pt-2" : ""}"><span>${label}</span><span class="whitespace-nowrap">${money(v)}</span></div>`;
    $("summary").innerHTML =
      legs.map((_, l) => line(`${rt ? `${LEG[l]}: ` : "Vé "}${esc(fare(l).fareName)} × ${types.length} khách (gồm thuế phí)`, fare(l).totalPrice)).join("") +
      (seatTotal ? line("Phí chọn ghế", seatTotal) : "") +
      (bagTotal ? line("Hành lý ký gửi thêm", bagTotal) : "") +
      line("Tổng", fareTotal + seatTotal + bagTotal, true);
  }

  $("seatmap").addEventListener("click", (e) => {
    const seat = e.target.closest("button[data-seat]")?.dataset.seat;
    if (!seat) return;
    const seats = legs[leg].seats;
    const owner = seats.indexOf(seat);
    if (owner >= 0) {
      seats[owner] = null;
      active = owner;
    } else if (types[active] !== "INF") {
      seats[active] = seat;
      const next = types.findIndex((t, i) => t !== "INF" && !seats[i]);
      if (next >= 0) active = next;
    }
    refresh();
  });
  form.addEventListener("click", (e) => {
    const pickBtn = e.target.closest("[data-pick]");
    const legBtn = e.target.closest("[data-leg]");
    if (pickBtn) active = Number(pickBtn.dataset.pick);
    if (legBtn) leg = Number(legBtn.dataset.leg);
    if (pickBtn || legBtn) refresh();
  });
  form.addEventListener("change", (e) => {
    const m = /^fare-(\d)$/.exec(e.target.name);
    if (m) {
      const l = Number(m[1]);
      const before = fare(l).cabin;
      legs[l].fareCode = e.target.value;
      if (fare(l).cabin !== before) legs[l].seats = [];
      leg = l;
    }
    refresh();
  });
  refresh();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const val = (el, name) => el.querySelector(`[name="${name}"]`)?.value.trim() ?? "";
    const passengers = types.map((type, i) => {
      const el = card(i);
      const kg = Number(val(el, "extraBaggageKg"));
      const seats = legs.map((x) => x.seats[i] ?? "");
      return {
        type,
        title: val(el, "title"),
        name: val(el, "name"),
        dateOfBirth: val(el, "dateOfBirth"),
        nationality: val(el, "nationality").toUpperCase() || undefined,
        document: { type: val(el, "docType"), number: val(el, "docNumber") },
        ...(kg ? { extraBaggageKg: kg } : {}),
        ...(seats.some(Boolean) ? { seats } : {}),
      };
    });
    const fd = new FormData(form);
    const b = await act(() =>
      api("/bookings", {
        segments: legs.map((x) => ({ flightId: x.f.flightId, fareCode: x.fareCode })),
        passengers,
        contact: { name: fd.get("c_name").trim() || undefined, phone: fd.get("c_phone").trim(), email: fd.get("c_email").trim() || undefined },
      }),
    );
    rememberTrip(tripOf(b));
    toast(`Đặt vé thành công · mã ${b.pnr}`);
    go(`/trip/${b.pnr}`, { name: b.passengers[0].name, new: 1 });
  });
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/** What "Vé của tôi" keeps about a booking. */
function tripOf(b) {
  const first = b.segments[0], last = b.segments[b.segments.length - 1];
  const rt = b.segments.length > 1 && last.destination.code === first.origin.code;
  return {
    pnr: b.pnr,
    name: b.passengers[0].name,
    route: rt ? `${first.origin.code} ⇄ ${first.destination.code}` : `${first.origin.code} → ${last.destination.code}`,
    date: first.departureTime.slice(0, 10),
  };
}

function paxCard(type, i, intl) {
  return `<div data-pax="${i}" class="border border-slate-200 rounded-lg p-3 mb-3">
    <div class="flex items-center gap-2 mb-2"><b>Hành khách ${i + 1}</b><span class="muted">${PAX_TYPE[type]}</span>
      ${type === "INF" ? `<span class="text-xs muted ml-auto">Ngồi cùng người lớn, không có ghế riêng</span>` : `<span class="ml-auto" data-seat-label></span><button type="button" class="btn !py-1 !px-2 text-xs" data-pick="${i}">Chọn ghế</button>`}
    </div>
    <div class="flex flex-wrap gap-3 mb-2">
      <label class="field">Danh xưng<select name="title">${opts(TITLES[type])}</select></label>
      <label class="field">Họ và tên *<input name="name" required placeholder="Nguyễn Văn An" size="24"></label>
      <label class="field">Ngày sinh *<input type="date" name="dateOfBirth" required max="${todayVN()}"></label>
      <label class="field">Quốc tịch<input name="nationality" value="VN" maxlength="2" size="3"></label>
    </div>
    <div class="flex flex-wrap gap-3">
      <label class="field">Giấy tờ *<select name="docType" required><option value="">Chọn giấy tờ</option>${intl ? "" : `<option value="NATIONAL_ID">CCCD</option>`}<option value="PASSPORT">Hộ chiếu</option></select></label>
      <label class="field">Số giấy tờ *<input name="docNumber" required size="13"></label>
      <label class="field">Hành lý ký gửi thêm<select name="extraBaggageKg">${opts(BAGGAGE.map((kg) => [kg, kg ? `+${kg} kg` : "Không"]))}</select></label>
    </div>
  </div>`;
}

// ------------------------------------------------------------------ my trips

const TRIPS_KEY = "flight-mock-trips";
const myTrips = () => JSON.parse(localStorage.getItem(TRIPS_KEY) || "[]");
const rememberTrip = (t) => localStorage.setItem(TRIPS_KEY, JSON.stringify([t, ...myTrips().filter((x) => x.pnr !== t.pnr)].slice(0, 20)));

async function viewTrips(p) {
  // The list lives in this browser; keep only bookings the server still has (in-memory data is lost on restart).
  const saved = myTrips();
  const checked = await Promise.all(
    saved.map((t) => api(`/bookings/${enc(t.pnr)}?name=${enc(t.name ?? "")}`).then((b) => ({ ...t, status: b.status }), (e) => (/không tìm thấy|No booking/i.test(e.message) ? null : t))),
  );
  const trips = checked.filter(Boolean);
  if (trips.length !== saved.length) localStorage.setItem(TRIPS_KEY, JSON.stringify(trips));
  view.innerHTML = `
    ${h1("Vé của tôi")}
    <form id="lookup" class="card flex flex-wrap items-end gap-3">
      <label class="field">Mã đặt chỗ<input name="pnr" required maxlength="6" placeholder="K7M2QX" class="uppercase" size="10" value="${esc(p.get("pnr") ?? "")}"></label>
      <label class="field">Họ tên một hành khách<input name="name" required placeholder="Nguyễn Văn An" size="22"></label>
      <button class="btn btn-primary">Tra cứu</button>
    </form>
    <div class="card">
      <h2 class="h2">Đã đặt trên trình duyệt này</h2>
      ${
        trips.length
          ? `<table class="tbl"><thead><tr><th>Mã</th><th>Trạng thái</th><th>Chặng</th><th>Ngày bay</th><th>Hành khách</th></tr></thead><tbody>${trips
              .map(
                (t) => `<tr data-href="#/trip/${esc(t.pnr)}?name=${enc(t.name)}">
                  <td class="font-mono font-semibold">${esc(t.pnr)}</td><td>${t.status ? badge(BOOKING_STATUS, t.status) : ""}</td><td>${esc(t.route)}</td><td>${fdate(t.date)}</td><td>${esc(t.name)}</td></tr>`,
              )
              .join("")}</tbody></table>`
          : empty("Chưa có. Đặt vé ở tab Tìm chuyến bay, hoặc tra cứu bằng mã đặt chỗ ở trên.")
      }
    </div>`;
  bindRowLinks();
  const form = $("lookup");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    go(`/trip/${form.pnr.value.trim().toUpperCase()}`, { name: form.elements.namedItem("name").value.trim() });
  });
}

async function viewTrip(p, pnr) {
  const name = p.get("name") ?? "";
  if (!name) return go("/trips", { pnr });
  const b = await api(`/bookings/${enc(pnr.toUpperCase())}?name=${enc(name)}`);
  rememberTrip(tripOf(b));
  view.innerHTML = `
    <p class="mb-3"><a href="#/trips">‹ Vé của tôi</a></p>
    ${p.get("new") ? `<div class="bg-emerald-50 text-emerald-800 rounded-xl px-4 py-3 mb-4">Đặt vé thành công. Hãy ghi lại <b>mã đặt chỗ ${esc(b.pnr)}</b> để tra cứu sau.</div>` : ""}
    ${h1(`<span class="font-mono">${esc(b.pnr)}</span>`, badge(BOOKING_STATUS, b.status))}
    ${bookingDetail(b)}`;
}

// ------------------------------------------------------- shared booking view

function bookingDetail(b, { admin = false } = {}) {
  const pr = b.price;
  const paxName = (id) => {
    const x = b.passengers.find((q) => q.id === id);
    return x ? esc(x.name) : esc(id);
  };
  const kv = (rows) => `<dl class="grid grid-cols-[130px_1fr] gap-x-3 gap-y-1.5">${rows.map(([k, v]) => `<dt class="muted">${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
  return `
    <div class="grid md:grid-cols-2 gap-4">
      <div class="card">
        <h2 class="h2">Thông tin</h2>
        ${kv([
          ...(admin ? [["Kênh", esc(CHANNEL[b.channel] ?? b.channel)]] : []),
          ["Đặt lúc", ts(b.createdAt)],
          ...(b.cancelledAt ? [["Huỷ lúc", `${ts(b.cancelledAt)}${b.cancelReason ? ` · ${esc(b.cancelReason)}` : ""}`]] : []),
          ["Liên hệ", `${b.contact.name ? `${esc(b.contact.name)}<br>` : ""}${esc(b.contact.phone)}${b.contact.email ? `<br>${esc(b.contact.email)}` : ""}`],
        ])}
      </div>
      <div class="card">
        <h2 class="h2">Giá</h2>
        ${kv([
          ["Giá vé", money(pr.baseFares)],
          ["Thuế, phí", money(pr.taxesAndFees)],
          ["Phí chọn ghế", money(pr.seatFees)],
          ["Hành lý thêm", money(pr.baggageFees)],
          ["<b>Tổng</b>", `<b>${money(pr.total)}</b>`],
          ...(b.refund ? [["Hoàn khi huỷ", money(b.refund.amount)]] : []),
        ])}
      </div>
    </div>
    <div class="card overflow-x-auto">
      <h2 class="h2">Chặng bay</h2>
      <table class="tbl"><thead><tr><th>Chuyến</th><th>Chặng</th><th>Khởi hành</th><th>Đến</th><th>Trạng thái</th><th>Loại vé</th><th>Hành lý</th></tr></thead>
      <tbody>${b.segments
        .map(
          (s) => `<tr>
            <td><b>${esc(s.flightNumber)}</b><div class="text-xs muted">${esc(s.airline.name)}</div></td>
            <td>${esc(s.origin.code)} → ${esc(s.destination.code)}<div class="text-xs muted">${esc(s.origin.city)} → ${esc(s.destination.city)}</div></td>
            <td class="whitespace-nowrap">${ftime(s.departureTime)}</td>
            <td class="whitespace-nowrap">${ftime(s.arrivalTime)}</td>
            <td>${badge(FLIGHT_STATUS, s.status)}${s.gate ? `<div class="text-xs muted">Cổng ${esc(s.gate)}</div>` : ""}</td>
            <td>${esc(s.fareName)}</td>
            <td class="whitespace-nowrap">${s.baggageAllowance.carryOnKg} kg xách tay<br>${s.baggageAllowance.checkedKg} kg ký gửi</td>
          </tr>`,
        )
        .join("")}</tbody></table>
    </div>
    <div class="card overflow-x-auto">
      <h2 class="h2">Hành khách</h2>
      <table class="tbl"><thead><tr><th>Họ tên</th><th>Loại</th><th>Ngày sinh</th><th>Giấy tờ</th><th>Ghế</th><th>Hành lý thêm</th><th>Số vé</th></tr></thead>
      <tbody>${b.passengers
        .map((x) => {
          const seats = b.seats.filter((s) => s.passengerId === x.id);
          const bags = b.extraBaggage.filter((s) => s.passengerId === x.id);
          return `<tr>
            <td>${esc(x.title ?? "")} <b>${esc(x.name)}</b></td>
            <td>${esc(PAX_TYPE[x.type] ?? x.type)}</td>
            <td class="whitespace-nowrap">${fdate(x.dateOfBirth)}</td>
            <td>${x.document ? `${x.document.type === "PASSPORT" ? "Hộ chiếu" : "CCCD"} <span class="font-mono">${esc(x.document.number)}</span>${x.document.expiryDate ? `<div class="text-xs muted">HH ${fdate(x.document.expiryDate)}</div>` : ""}` : "—"}</td>
            <td>${seats.map((s) => `<b>${esc(s.seatNumber)}</b>${s.fee ? ` <span class="text-xs muted">${money(s.fee)}</span>` : ""}`).join("<br>") || "—"}</td>
            <td>${bags.map((s) => `+${s.extraKg} kg <span class="text-xs muted">${money(s.fee)}</span>`).join("<br>") || "—"}</td>
            <td class="font-mono">${esc(x.ticketNumber ?? "—")}</td>
          </tr>`;
        })
        .join("")}</tbody></table>
    </div>
    ${
      b.refund
        ? `<div class="card overflow-x-auto">
            <h2 class="h2">Hoàn tiền: ${money(b.refund.amount)} <span class="muted font-normal">· ${ts(b.refund.createdAt)}</span></h2>
            <table class="tbl"><thead><tr><th>Chặng</th><th>Hành khách</th><th class="text-right">Hoàn</th><th>Quy tắc</th></tr></thead>
            <tbody>${b.refund.lines
              .map((l) => `<tr><td>${esc(l.segmentId)}</td><td>${paxName(l.passengerId)}</td><td class="text-right">${money(l.amount)}</td><td class="muted">${esc(REFUND_RULE[l.ruleCode] ?? l.rule)}</td></tr>`)
              .join("")}</tbody></table>
          </div>`
        : ""
    }`;
}

function bindRowLinks(root = view) {
  root.querySelectorAll("tr[data-href]").forEach((tr) => tr.addEventListener("click", () => (location.hash = tr.dataset.href)));
}

// =============================================================== ADMIN MODE

// ------------------------------------------------------------------ flights

async function viewAdminFlights(p) {
  const list = await airports();
  const q = { origin: "HAN", destination: "SGN", date: todayVN(), ...pick(p, ["origin", "destination", "date"]) };
  const data = await adminApi(`/flights?${new URLSearchParams(q)}`);

  view.innerHTML = `
    ${h1("Chuyến bay", `<button class="btn btn-primary ml-auto" id="add-flight">+ Thêm chuyến bay</button>`)}
    <form id="search" class="card flex flex-wrap items-end gap-3">
      <label class="field">Điểm đi<select name="origin">${airportOptions(list, q.origin)}</select></label>
      <button type="button" class="btn" id="swap" title="Đổi chiều">⇄</button>
      <label class="field">Điểm đến<select name="destination">${airportOptions(list, q.destination)}</select></label>
      <label class="field">Ngày bay<input type="date" name="date" value="${esc(q.date)}" required></label>
      <button class="btn btn-primary">Tìm chuyến</button>
    </form>
    <div class="card">
      <h2 class="h2">${esc(data.origin)} → ${esc(data.destination)} · ${fdate(data.date)} <span class="muted font-normal">(${data.flights.length} chuyến)</span></h2>
      ${
        data.flights.length
          ? data.flights.map((f, i) => adminFlightRow(f, i)).join("")
          : empty(data.routeExists ? "Ngày này chặng không còn chuyến đặt được." : "Không có đường bay thẳng giữa hai sân bay này.")
      }
    </div>`;

  view.querySelectorAll("[data-flight]").forEach((el) => el.addEventListener("click", () => openFlight(data.flights[Number(el.dataset.flight)])));
  const form = $("search");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    go("/admin/flights", Object.fromEntries(new FormData(form)));
  });
  $("swap").addEventListener("click", () => ([form.origin.value, form.destination.value] = [form.destination.value, form.origin.value]));
  $("add-flight").addEventListener("click", () => openNewFlight(q));
}

/** Same layout as the customer's flight row; the right side shows load and an edit button. */
function adminFlightRow(f, i) {
  const tags =
    (f.custom ? `<span class="badge ${BLUE}">admin thêm</span>` : "") +
    (f.timeChanged ? ` <span class="badge bg-amber-50 text-amber-800">đã đổi giờ</span>` : "") +
    (f.status !== "SCHEDULED" ? ` ${badge(FLIGHT_STATUS, f.status)}` : "");
  const stat = (label, value) => `<div class="text-right"><div class="text-xs muted">${label}</div><div class="font-semibold">${value}</div></div>`;
  return `<div class="${flightRowCls} cursor-pointer hover:bg-slate-50 -mx-2 px-2 rounded-lg" data-flight="${i}">
    ${flightInfo(f, tags)}
    <div class="flex flex-wrap items-center gap-6 flex-1 justify-end">
      ${f.cabins.map((c) => stat(`Trống ${CABIN[c.cabin].toLowerCase()}`, `${c.seatsAvailable}/${c.capacity}`)).join("")}
      ${f.blockedSeats ? stat("Ghế khoá", f.blockedSeats) : ""}
      ${stat("Khách đặt", f.passengers || "—")}
      ${stat("Giá từ", money(f.lowestPricePerAdult))}
      <span class="btn">${f.status === "SCHEDULED" ? "Sửa" : "Xem"}</span>
    </div>
  </div>`;
}

const dlgHead = (title, extra = "") =>
  `<div class="flex items-center gap-2 px-5 py-3.5 border-b border-slate-200"><h2 class="font-semibold">${title}</h2>${extra}<button class="ml-auto text-xl px-2 cursor-pointer" data-close aria-label="Đóng">×</button></div>`;
const bindClose = () => dialog.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", () => dialog.close()));

async function openFlight(f) {
  let changed = false;
  const editable = f.status === "SCHEDULED";
  dialog.innerHTML = `
    ${dlgHead(`${esc(f.flightNumber)} · ${esc(f.origin.code)} → ${esc(f.destination.code)} · ${fdate(f.departureTime)}`, badge(FLIGHT_STATUS, f.status))}
    <div class="px-5 py-4 max-h-[80vh] overflow-auto">
      <div class="flex flex-wrap gap-x-8 gap-y-1 mb-4">
        <div><span class="muted">Mã chuyến</span> <span class="font-mono">${esc(f.flightId)}</span></div>
        <div>${esc(f.airline.name)} · ${esc(f.aircraft)}</div>
        ${f.bookings.length ? `<a href="#/admin/bookings?flightId=${esc(f.flightId)}">${f.bookings.length} đặt chỗ</a>` : `<span class="muted">Chưa có đặt chỗ</span>`}
      </div>
      <form id="edit-time" class="flex flex-wrap items-end gap-3 mb-4 p-3 bg-slate-50 rounded-lg">
        <label class="field">Giờ khởi hành (giờ địa phương)<input type="time" name="departureTime" value="${hm(f.departureTime)}" required ${editable ? "" : "disabled"}></label>
        <label class="field">Thời gian bay (phút)<input type="number" name="durationMinutes" min="20" max="1200" value="${f.durationMinutes}" required class="w-28" ${editable ? "" : "disabled"}></label>
        <button class="btn btn-primary" ${editable ? "" : "disabled"}>Lưu giờ bay</button>
        <span class="text-xs muted">${editable ? `Hạ cánh ${ftime(f.arrivalTime)}. Vé đã đặt hiển thị giờ mới.` : "Chuyến đã khởi hành, không sửa được."}</span>
      </form>
      <table class="tbl mb-4"><thead><tr><th>Loại vé</th><th>Khoang</th><th class="text-right">Ký gửi</th><th class="text-right">Còn</th><th class="text-right">Giá / người lớn</th></tr></thead>
        <tbody>${f.fares
          .map(
            (x) => `<tr><td>${esc(x.fareName)}</td><td>${CABIN[x.cabin]}</td><td class="text-right">${x.checkedBaggageKg} kg</td>
              <td class="text-right">${x.available ? x.seatsLeft : `<span class="badge ${GRAY}">hết</span>`}</td><td class="text-right">${money(x.pricePerAdult)}</td></tr>`,
          )
          .join("")}</tbody></table>
      <h2 class="h2">Sơ đồ ghế</h2>
      <p class="text-xs muted mb-2">Bấm ghế trống để khoá (không bán), bấm ghế đã khoá để mở lại. Bấm ghế khách đã chọn để xem đặt chỗ.</p>
      <div id="seatmap" class="muted">Đang tải…</div>
      ${f.custom ? `<div class="mt-4 pt-4 border-t border-slate-200"><button class="btn btn-danger" id="dlg-delete" ${f.bookings.length ? "disabled title='Chuyến đã có khách'" : ""}>Xoá chuyến</button></div>` : ""}
    </div>`;
  dialog.showModal();
  bindClose();
  dialog.addEventListener("close", () => changed && render(), { once: true });

  $("edit-time").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await act(() => adminApi(`/flights/${enc(f.flightId)}`, { departureTime: fd.get("departureTime"), durationMinutes: Number(fd.get("durationMinutes")) }, "PATCH"), "Đã đổi giờ bay");
    changed = true;
    dialog.close();
  });
  $("dlg-delete")?.addEventListener("click", async () => {
    if (!confirm(`Xoá chuyến ${f.flightNumber} ngày ${fdate(f.departureTime)}?`)) return;
    await act(() => adminApi(`/flights/${enc(f.flightId)}`, undefined, "DELETE"), "Đã xoá chuyến");
    changed = true;
    dialog.close();
  });

  const showSeats = (map) => {
    const booked = new Map(map.occupants.map((o) => [o.seatNumber, `${o.pnr} · ${o.passenger}`]));
    const pnrOf = new Map(map.occupants.map((o) => [o.seatNumber, o.pnr]));
    const blocked = new Set(map.blockedSeats);
    $("seatmap").className = "";
    $("seatmap").innerHTML = `
      <div class="flex flex-wrap gap-8">${map.cabins
        .map((c) => `<div><div class="mb-2"><b>${CABIN[c.cabin]}</b> <span class="muted">· còn ${c.seatsAvailable} ghế trống · ${esc(c.layout)}</span></div>${seatGrid(c, { booked, blocked, pickable: editable })}</div>`)
        .join("")}</div>
      ${legend([["seat-free", "Còn trống"], ["seat-taken", "Đã bán (hệ thống)"], ["seat-booked", "Khách đã chọn ghế"], ["seat-blocked", "Admin khoá"], ["seat-free seat-xl", "Hàng rộng chân"]])}
      ${
        map.occupants.length
          ? `<table class="tbl mt-4"><thead><tr><th>Ghế</th><th>Hành khách</th><th>Mã đặt chỗ</th></tr></thead><tbody>${map.occupants
              .map((o) => `<tr data-href="#/admin/booking/${esc(o.pnr)}"><td><b>${esc(o.seatNumber)}</b></td><td>${esc(o.passenger)}</td><td class="font-mono">${esc(o.pnr)}</td></tr>`)
              .join("")}</tbody></table>`
          : ""
      }`;
    bindRowLinks(dialog);
    $("seatmap").querySelectorAll("button[data-seat]").forEach((b) =>
      b.addEventListener("click", async () => {
        const seat = b.dataset.seat;
        if (pnrOf.has(seat)) return (location.hash = `#/admin/booking/${pnrOf.get(seat)}`);
        const block = !blocked.has(seat);
        const next = await act(() => adminApi(`/flights/${enc(f.flightId)}/seats/${enc(seat)}`, { blocked: block }), block ? `Đã khoá ghế ${seat}` : `Đã mở ghế ${seat}`);
        changed = true;
        showSeats(next);
      }),
    );
  };
  try {
    showSeats(await adminApi(`/flights/${enc(f.flightId)}/seats`));
  } catch (e) {
    $("seatmap").textContent = e.message;
  }
}

async function openNewFlight(prefill) {
  const [list, r] = await Promise.all([airports(), rules()]);
  dialog.innerHTML = `
    ${dlgHead("Thêm chuyến bay")}
    <form class="px-5 py-4 flex flex-col gap-3" id="new-flight">
      <div class="flex flex-wrap gap-3">
        <label class="field">Hãng<select name="airline">${opts(r.airlines.map((a) => [a.code, `${a.code} · ${a.name}`]))}</select></label>
        <label class="field">Số hiệu<input name="flightNumber" required placeholder="VD: 1234" size="10"></label>
        <label class="field">Máy bay<select name="aircraft">${opts([["", "Tự động"], ["A321", "Airbus A321"], ["A20N", "Airbus A320neo"], ["B789", "Boeing 787-9"]])}</select></label>
      </div>
      <div class="flex flex-wrap gap-3">
        <label class="field">Đi<select name="origin">${airportOptions(list, prefill.origin || "HAN")}</select></label>
        <label class="field">Đến<select name="destination">${airportOptions(list, prefill.destination || "SGN")}</select></label>
      </div>
      <div class="flex flex-wrap gap-3">
        <label class="field">Ngày bay<input type="date" name="date" required value="${esc(prefill.date || todayVN())}"></label>
        <label class="field">Giờ khởi hành (giờ địa phương)<input type="time" name="departureTime" required value="08:00"></label>
        <label class="field">Thời gian bay (phút)<input type="number" name="durationMinutes" min="20" max="1200" placeholder="tự tính" class="w-28"></label>
      </div>
      <label class="field">Giá cơ bản hạng rẻ nhất (₫, chưa thuế)<input type="number" name="basePrice" min="50000" step="1000" placeholder="để trống: tính tự động" class="w-60"></label>
      <p class="text-xs muted">Số hiệu chỉ cần phần số, mã hãng được thêm tự động. Các hạng vé khác tính theo hệ số của loại vé.</p>
      <div class="flex gap-2"><button class="btn btn-primary">Thêm chuyến</button><button type="button" class="btn" data-close>Huỷ</button></div>
    </form>`;
  dialog.showModal();
  bindClose();
  const form = $("new-flight");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = Object.fromEntries(new FormData(form));
    const body = { ...fd, durationMinutes: fd.durationMinutes ? Number(fd.durationMinutes) : undefined, basePrice: fd.basePrice ? Number(fd.basePrice) : undefined };
    const f = await act(() => adminApi("/flights", body), "Đã thêm chuyến bay");
    dialog.close();
    go("/admin/flights", { origin: f.origin.code, destination: f.destination.code, date: f.departureTime.slice(0, 10) });
  });
}

// ----------------------------------------------------------------- bookings

const PAGE = 25;

async function viewAdminBookings(p) {
  const [status, q, flightId, page] = [p.get("status") ?? "", p.get("q") ?? "", p.get("flightId") ?? "", Number(p.get("page") ?? 0)];
  const qs = new URLSearchParams({ limit: PAGE, offset: page * PAGE });
  if (status) qs.set("status", status);
  if (q) qs.set("query", q);
  if (flightId) qs.set("flightId", flightId);
  const data = await adminApi(`/bookings?${qs}`);
  const pages = Math.max(1, Math.ceil(data.total / PAGE));
  view.innerHTML = `
    ${h1("Đặt chỗ")}
    <form id="filters" class="card flex flex-wrap items-end gap-3">
      <label class="field">Tìm (mã, email, SĐT, tên)<input name="q" value="${esc(q)}" placeholder="K7M2QX hoặc nguyen" size="26"></label>
      <label class="field">Trạng thái<select name="status">${opts([["", "Tất cả"], ...Object.entries(BOOKING_STATUS).map(([k, [l]]) => [k, l])], status)}</select></label>
      <label class="field">Chuyến bay<input name="flightId" value="${esc(flightId)}" placeholder="VN214-HAN-SGN-20270112" size="26"></label>
      <button class="btn btn-primary">Lọc</button>
      ${status || q || flightId ? `<a class="btn" href="#/admin/bookings">Xoá lọc</a>` : ""}
    </form>
    <div class="card overflow-x-auto">
      ${
        data.bookings.length === 0
          ? empty("Không có đặt chỗ nào.")
          : `<table class="tbl">
              <thead><tr><th>Mã</th><th>Trạng thái</th><th>Kênh</th><th>Đặt lúc</th><th>Hành khách</th><th>Chuyến</th><th class="text-right">Tổng tiền</th></tr></thead>
              <tbody>${data.bookings
                .map(
                  (b) => `<tr data-href="#/admin/booking/${esc(b.pnr)}">
                    <td class="font-mono font-semibold">${esc(b.pnr)}</td>
                    <td>${badge(BOOKING_STATUS, b.status)}</td>
                    <td>${esc(CHANNEL[b.channel] ?? b.channel)}</td>
                    <td class="whitespace-nowrap">${ts(b.createdAt)}</td>
                    <td>${b.passengers.map(esc).join("<br>")}<div class="text-xs muted">${esc(b.contact.phone)}${b.contact.email ? ` · ${esc(b.contact.email)}` : ""}</div></td>
                    <td class="font-mono text-xs">${b.segments.map(esc).join("<br>")}</td>
                    <td class="text-right">${money(b.total)}</td>
                  </tr>`,
                )
                .join("")}</tbody></table>
            <div class="flex items-center justify-end gap-2 mt-3">
              <span class="muted">${data.total} đặt chỗ · trang ${page + 1}/${pages}</span>
              <button class="btn" id="prev" ${page === 0 ? "disabled" : ""}>‹ Trước</button>
              <button class="btn" id="next" ${page + 1 >= pages ? "disabled" : ""}>Sau ›</button>
            </div>`
      }
    </div>`;
  bindRowLinks();
  const form = $("filters");
  const submit = () => go("/admin/bookings", { q: form.q.value.trim(), status: form.status.value, flightId: form.flightId.value.trim() });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit();
  });
  form.status.addEventListener("change", submit);
  const nav = (n) => go("/admin/bookings", { q, status, flightId, page: n || "" });
  $("prev")?.addEventListener("click", () => nav(page - 1));
  $("next")?.addEventListener("click", () => nav(page + 1));
}

async function viewAdminBooking(_p, pnr) {
  const b = await adminApi(`/bookings/${enc(pnr.toUpperCase())}`);
  view.innerHTML = `
    <p class="mb-3"><a href="#/admin/bookings">‹ Danh sách đặt chỗ</a></p>
    ${h1(`<span class="font-mono">${esc(b.pnr)}</span>`, badge(BOOKING_STATUS, b.status) + (b.status === "CONFIRMED" ? `<button class="btn btn-danger ml-auto" id="cancel">Huỷ đặt chỗ</button>` : ""))}
    ${bookingDetail(b, { admin: true })}`;
  $("cancel")?.addEventListener("click", async () => {
    const reason = prompt(`Huỷ ${b.pnr}? Lý do (tuỳ chọn):`, "");
    if (reason === null) return;
    const r = await act(() => adminApi(`/bookings/${b.pnr}/cancel`, { reason: reason || undefined }));
    toast(`Đã huỷ, hoàn ${money(r.refund.amount)}`);
    render();
  });
}

// ------------------------------------------------------------------- system

async function viewAdminSystem() {
  const r = await rules();
  view.innerHTML = `
    ${h1("Hệ thống")}
    <div class="grid md:grid-cols-2 gap-4">
      <div class="card">
        <h2 class="h2">Kết nối MCP</h2>
        <p>Endpoint: <span class="font-mono">${esc(location.origin)}/mcp</span></p>
        <p class="muted">Streamable HTTP, POST; <span class="font-mono">initialize</span> trả header <span class="font-mono">Mcp-Session-Id</span> để gửi kèm các lần gọi sau. Header <span class="font-mono">Authorization: Bearer &lt;MCP_AUTH_TOKEN&gt;</span> nếu server có đặt token.</p>
        <p class="mt-2">Tài liệu API khách hàng: <a href="docs/" target="_blank">${esc(location.origin)}/docs</a></p>
      </div>
      <div class="card">
        <h2 class="h2">Xoá dữ liệu</h2>
        <p class="muted mb-3">Xoá toàn bộ đặt chỗ và chuyến bay admin thêm. Lịch bay thường giữ nguyên vì được sinh tự động.</p>
        <button class="btn btn-danger" id="reset-data">Xoá toàn bộ dữ liệu</button>
      </div>
    </div>
    <div class="card overflow-x-auto">
      <h2 class="h2">Hãng bay</h2>
      <table class="tbl"><thead><tr><th>Mã</th><th>Tên</th><th>Loại</th><th>Loại vé bán</th></tr></thead>
        <tbody>${r.airlines.map((a) => `<tr><td class="font-mono">${esc(a.code)}</td><td>${esc(a.name)}</td><td>${a.lowCost ? "Giá rẻ" : "Truyền thống"}</td><td>${a.fares.map(esc).join(", ")}</td></tr>`).join("")}</tbody></table>
    </div>
    <div class="card overflow-x-auto">
      <h2 class="h2">Loại vé</h2>
      <table class="tbl"><thead><tr><th>Mã</th><th>Tên</th><th>Khoang</th><th class="text-right">Xách tay</th><th class="text-right">Ký gửi</th><th>Hoàn vé</th><th>Chọn ghế</th><th>Hãng bán</th></tr></thead>
        <tbody>${r.fareFamilies
          .map(
            (x) => `<tr><td class="font-mono">${esc(x.fareCode)}</td><td>${esc(x.name)}</td><td>${CABIN[x.cabin]}</td>
              <td class="text-right">${x.carryOnKg} kg</td><td class="text-right">${x.checkedBaggageKg} kg</td>
              <td>${x.refundable ? `Có, phí ${money(x.refundFeePerPassengerPerSegment)}` : "Không (chỉ hoàn thuế, phí)"}</td>
              <td>${{ PAID: "Mất phí", STANDARD_FREE: "Ghế thường miễn phí", FREE: "Miễn phí" }[x.seatSelection]}</td>
              <td>${x.offeredBy.join(", ")}</td></tr>`,
          )
          .join("")}</tbody></table>
      <p class="text-xs muted mt-3">Hành lý thêm (nội địa, mỗi khách mỗi chặng): ${Object.entries(r.extraBaggagePackages).map(([kg, pr]) => `${kg} kg ${money(pr)}`).join(" · ")}. Quốc tế ×2.</p>
    </div>`;
  $("reset-data").addEventListener("click", async () => {
    if (prompt('Gõ "XOA" để xác nhận xoá toàn bộ dữ liệu:') !== "XOA") return;
    const res = await act(() => adminApi("/reset", { confirm: true }));
    toast(`Đã xoá ${res.bookingsRemoved} đặt chỗ, ${res.flightsRemoved} chuyến admin thêm`);
    render();
  });
}

// --------------------------------------------------------------------- boot

api("/info")
  .then((info) => {
    if (!info.admin) document.querySelector('#modes [data-mode="admin"]').remove();
  })
  .catch(() => {});
render();
