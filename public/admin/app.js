"use strict";

// ------------------------------------------------------------------ helpers

const BASE = location.pathname.replace(/\/+$/, "");
const view = document.getElementById("view");
const dialog = document.getElementById("flight-dialog");

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (n) => (n === null || n === undefined ? "—" : new Intl.NumberFormat("vi-VN").format(n) + " ₫");
const ts = (iso) =>
  iso
    ? new Date(iso).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", year: "numeric" })
    : "—";
/** Flight times are airport-local ISO strings with offset: show them as written. */
const ftime = (iso) => (iso ? `${iso.slice(11, 16)} <span class="muted">${iso.slice(8, 10)}/${iso.slice(5, 7)}</span>` : "—");
const fdate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const hours = (min) => `${Math.floor(min / 60)}h${String(min % 60).padStart(2, "0")}`;

async function api(path, body) {
  const res = await fetch(`${BASE}/api${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error?.message || `${res.status} ${res.statusText}`);
    err.code = data.error?.code;
    throw err;
  }
  return data;
}

let toastTimer;
function toast(msg, isError = false) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.className = `show${isError ? " err" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ""), isError ? 6000 : 3000);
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

const BOOKING_STATUS = {
  HELD: ["Đang giữ chỗ", "b-amber"],
  TICKETED: ["Đã xuất vé", "b-green"],
  CANCELLED: ["Đã huỷ", "b-red"],
  EXPIRED: ["Hết hạn", "b-gray"],
};
const FLIGHT_STATUS = {
  SCHEDULED: ["Đúng lịch", "b-green"],
  DELAYED: ["Trễ", "b-amber"],
  BOARDING: ["Đang lên máy bay", "b-blue"],
  DEPARTED: ["Đã cất cánh", "b-gray"],
  ARRIVED: ["Đã hạ cánh", "b-gray"],
  CANCELLED: ["Đã huỷ", "b-red"],
};
const REFUND_RULE = {
  FLIGHT_CANCELLED: "Hãng huỷ chuyến: hoàn toàn bộ, kể cả ghế và hành lý",
  DEPARTED: "Chặng đã bay: không hoàn",
  REFUNDABLE: "Vé hoàn được: trừ phí hoàn; phí ghế, hành lý không hoàn",
  NON_REFUNDABLE: "Vé không hoàn: chỉ trả lại thuế và phí sân bay",
};
const duration = (min) => {
  const sign = min < 0 ? "−" : "+";
  let m = Math.abs(min);
  const d = Math.floor(m / 1440);
  m -= d * 1440;
  const h = Math.floor(m / 60);
  m -= h * 60;
  return sign + [d && `${d} ngày`, h && `${h} giờ`, m && `${m} phút`].filter(Boolean).join(" ");
};
const PAX_TYPE = { ADT: "Người lớn", CHD: "Trẻ em", INF: "Em bé" };
const badge = (map, key) => {
  const [label, cls] = map[key] ?? [key, "b-gray"];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
};
const flightBadge = (f) =>
  badge(FLIGHT_STATUS, f.status) + (f.delayMinutes ? ` <span class="muted nowrap">+${f.delayMinutes} phút</span>` : "");

let airportsCache;
async function airports() {
  airportsCache ??= (await api("/airports")).airports;
  return airportsCache;
}

let clockNow = new Date().toISOString();
async function refreshClock(stats) {
  try {
    stats ??= await api("/stats");
    clockNow = stats.now;
    const shifted = stats.clockOffsetMinutes
      ? `<span class="shifted" title="Đồng hồ đã bị tua">${duration(stats.clockOffsetMinutes)}</span>`
      : "";
    document.getElementById("clock").innerHTML = `Giờ hệ thống: ${ts(stats.now)}${shifted}`;
  } catch {
    /* header only */
  }
}
const todayVN = () => new Date(new Date(clockNow).getTime() + 7 * 3600e3).toISOString().slice(0, 10);

// ------------------------------------------------------------------- router

const routes = [
  [/^\/?$/, "dashboard", viewDashboard],
  [/^\/bookings$/, "bookings", viewBookings],
  [/^\/booking\/([A-Z0-9]{6})$/i, "bookings", viewBooking],
  [/^\/flights$/, "flights", viewFlights],
  [/^\/system$/, "system", viewSystem],
];

function parseHash() {
  const raw = location.hash.replace(/^#/, "") || "/";
  const [path, query = ""] = raw.split("?");
  return { path, params: new URLSearchParams(query) };
}

function go(path, params) {
  const q = params ? new URLSearchParams(Object.entries(params).filter(([, v]) => v !== "" && v !== undefined && v !== null)).toString() : "";
  location.hash = `#${path}${q ? `?${q}` : ""}`;
}

async function render() {
  if (dialog.open) dialog.close();
  const { path, params } = parseHash();
  const route = routes.find(([re]) => re.test(path));
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("active", route && a.dataset.nav === route[1]));
  if (!route) {
    view.innerHTML = `<div class="error">Không có trang này.</div>`;
    return;
  }
  const match = path.match(route[0]);
  try {
    await route[2](params, ...match.slice(1));
  } catch (e) {
    view.innerHTML = `<div class="error">${esc(e.message)}</div>`;
  }
}
window.addEventListener("hashchange", render);

// ---------------------------------------------------------------- dashboard

async function viewDashboard() {
  const [stats, booked, latest] = await Promise.all([api("/stats"), api("/flights/booked"), api("/bookings?limit=6")]);
  refreshClock(stats);
  const b = stats.bookings;
  const r = stats.revenueVnd;
  const upcoming = booked.flights.filter((f) => !["DEPARTED", "ARRIVED"].includes(f.status)).slice(0, 10);
  view.innerHTML = `
    <h1>Tổng quan</h1>
    <div class="stats">
      ${stat("Tổng đặt chỗ", b.total, "#/bookings")}
      ${stat("Đang giữ chỗ", b.HELD, "#/bookings?status=HELD")}
      ${stat("Đã xuất vé", b.TICKETED, "#/bookings?status=TICKETED")}
      ${stat("Đã huỷ", b.CANCELLED, "#/bookings?status=CANCELLED")}
      ${stat("Hết hạn", b.EXPIRED, "#/bookings?status=EXPIRED")}
      ${stat("Khách đã có vé", stats.ticketedPassengers)}
    </div>
    <div class="stats">
      ${stat("Đã thu", money(r.collected))}
      ${stat("Đã hoàn", money(r.refunded))}
      ${stat("Thực thu", money(r.net))}
      ${stat("Chuyến bị chỉnh", stats.flightOverrides, "#/flights")}
    </div>
    <div class="card">
      <h2>Chuyến sắp bay có khách</h2>
      ${upcoming.length ? flightTable(upcoming, { route: true }) : `<div class="empty">Chưa có chuyến nào có khách đặt.</div>`}
    </div>
    <div class="grid cols-2">
      <div class="card">
        <h2>Chặng được đặt nhiều</h2>
        ${
          stats.topRoutes.length
            ? `<table><thead><tr><th>Chặng</th><th class="num">Lượt chặng</th></tr></thead><tbody>
                ${stats.topRoutes.map((t) => `<tr><td>${esc(t.route.replace("-", " → "))}</td><td class="num">${t.segments}</td></tr>`).join("")}
              </tbody></table>`
            : `<div class="empty">Chưa có dữ liệu.</div>`
        }
      </div>
      <div class="card">
        <h2>Đặt chỗ mới nhất</h2>
        ${
          latest.bookings.length
            ? `<table><tbody>${latest.bookings
                .map(
                  (x) => `<tr class="clickable" data-pnr="${esc(x.pnr)}">
                    <td class="mono"><a href="#/booking/${esc(x.pnr)}">${esc(x.pnr)}</a></td>
                    <td>${badge(BOOKING_STATUS, x.status)}</td>
                    <td class="muted">${x.segments.map((id) => esc(id.split("-").slice(1, 3).join(" → "))).join(", ")}</td>
                    <td class="num">${money(x.total)}</td>
                  </tr>`,
                )
                .join("")}</tbody></table>`
            : `<div class="empty">Chưa có đặt chỗ.</div>`
        }
      </div>
    </div>`;
  bindFlightRows(upcoming);
  view.querySelectorAll("tr[data-pnr]").forEach((tr) => tr.addEventListener("click", () => go(`/booking/${tr.dataset.pnr}`)));
}

function stat(label, value, href) {
  const inner = `<div class="label">${esc(label)}</div><div class="value">${esc(value)}</div>`;
  return href ? `<a class="stat" href="${href}" style="color:inherit;text-decoration:none">${inner}</a>` : `<div class="stat">${inner}</div>`;
}

// ----------------------------------------------------------------- bookings

const PAGE = 25;

async function viewBookings(params) {
  const status = params.get("status") ?? "";
  const q = params.get("q") ?? "";
  const flightId = params.get("flightId") ?? "";
  const page = Number(params.get("page") ?? 0);
  const qs = new URLSearchParams({ limit: PAGE, offset: page * PAGE });
  if (status) qs.set("status", status);
  if (q) qs.set("query", q);
  if (flightId) qs.set("flightId", flightId);
  const data = await api(`/bookings?${qs}`);
  refreshClock();
  const pages = Math.max(1, Math.ceil(data.total / PAGE));
  view.innerHTML = `
    <h1>Đặt chỗ</h1>
    <form class="filters" id="filters">
      <label class="field">Tìm (PNR, email, SĐT, tên)
        <input name="q" value="${esc(q)}" placeholder="VD: K7M2QX hoặc nguyen" size="28">
      </label>
      <label class="field">Trạng thái
        <select name="status">
          <option value="">Tất cả</option>
          ${Object.entries(BOOKING_STATUS).map(([k, [l]]) => `<option value="${k}" ${k === status ? "selected" : ""}>${l}</option>`).join("")}
        </select>
      </label>
      <label class="field">Chuyến bay
        <input name="flightId" value="${esc(flightId)}" placeholder="SM214-HAN-SGN-20270112" size="26">
      </label>
      <button class="primary">Lọc</button>
      ${status || q || flightId ? `<button type="button" id="clear">Xoá lọc</button>` : ""}
    </form>
    <div class="card">
      ${
        data.bookings.length === 0
          ? `<div class="empty">Không có đặt chỗ nào.</div>`
          : `<div class="table-wrap"><table>
              <thead><tr><th>PNR</th><th>Trạng thái</th><th>Tạo lúc</th><th>Hành khách</th><th>Chuyến</th><th class="num">Tổng tiền</th><th class="num">Đã thu</th><th class="num">Đã hoàn</th></tr></thead>
              <tbody>${data.bookings
                .map(
                  (b) => `<tr class="clickable" data-pnr="${esc(b.pnr)}">
                    <td class="mono"><a href="#/booking/${esc(b.pnr)}">${esc(b.pnr)}</a></td>
                    <td>${badge(BOOKING_STATUS, b.status)}</td>
                    <td class="nowrap">${ts(b.createdAt)}</td>
                    <td>${b.passengers.map(esc).join("<br>")}<div class="muted">${esc(b.contactEmail)}</div></td>
                    <td class="mono">${b.segments.map(esc).join("<br>")}</td>
                    <td class="num">${money(b.total)}</td>
                    <td class="num">${money(b.amountPaid)}</td>
                    <td class="num">${b.refunded ? money(b.refunded) : "—"}</td>
                  </tr>`,
                )
                .join("")}</tbody></table></div>
            <div class="pager">
              <span class="muted">${data.total} đặt chỗ · trang ${page + 1}/${pages}</span>
              <button id="prev" ${page === 0 ? "disabled" : ""}>‹ Trước</button>
              <button id="next" ${page + 1 >= pages ? "disabled" : ""}>Sau ›</button>
            </div>`
      }
    </div>`;
  const form = document.getElementById("filters");
  const submit = () => {
    const f = new FormData(form);
    go("/bookings", { q: f.get("q").trim(), status: f.get("status"), flightId: f.get("flightId").trim() });
  };
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit();
  });
  form.status.addEventListener("change", submit);
  document.getElementById("clear")?.addEventListener("click", () => go("/bookings"));
  view.querySelectorAll("tr[data-pnr]").forEach((tr) => tr.addEventListener("click", () => go(`/booking/${tr.dataset.pnr}`)));
  const nav = (p) => go("/bookings", { q, status, flightId, page: p || "" });
  document.getElementById("prev")?.addEventListener("click", () => nav(page - 1));
  document.getElementById("next")?.addEventListener("click", () => nav(page + 1));
}

async function viewBooking(_params, pnr) {
  const b = await api(`/bookings/${encodeURIComponent(pnr.toUpperCase())}`);
  refreshClock();
  const active = b.status === "HELD" || b.status === "TICKETED";
  const p = b.price;
  const paxName = (id) => {
    const x = b.passengers.find((q) => q.id === id);
    return x ? `${esc(x.lastName)} ${esc(x.firstName)}` : esc(id);
  };
  view.innerHTML = `
    <p><a href="#/bookings">‹ Danh sách đặt chỗ</a></p>
    <div class="head">
      <h1 class="mono">${esc(b.pnr)}</h1>
      ${badge(BOOKING_STATUS, b.status)}
      <div class="actions">
        ${active && p.balanceDue > 0 ? `<button class="primary" id="pay">Ghi nhận chuyển khoản ${money(p.balanceDue)}</button>` : ""}
        ${active ? `<button class="danger" id="cancel">Huỷ đặt chỗ</button>` : ""}
      </div>
    </div>
    <div class="grid cols-2">
      <div class="card">
        <h2>Thông tin</h2>
        <dl class="kv">
          <dt>Tạo lúc</dt><dd>${ts(b.createdAt)}</dd>
          ${b.holdExpiresAt ? `<dt>Giữ chỗ đến</dt><dd>${ts(b.holdExpiresAt)}</dd>` : ""}
          ${b.ticketedAt ? `<dt>Xuất vé lúc</dt><dd>${ts(b.ticketedAt)}</dd>` : ""}
          ${b.cancelledAt ? `<dt>Huỷ lúc</dt><dd>${ts(b.cancelledAt)}${b.cancelReason ? ` · ${esc(b.cancelReason)}` : ""}</dd>` : ""}
          <dt>Liên hệ</dt><dd>${b.contact.name ? `${esc(b.contact.name)}<br>` : ""}${esc(b.contact.email)}<br>${esc(b.contact.phone)}</dd>
        </dl>
      </div>
      <div class="card">
        <h2>Giá</h2>
        <dl class="kv">
          <dt>Giá vé</dt><dd>${money(p.baseFares)}</dd>
          <dt>Thuế, phí</dt><dd>${money(p.taxesAndFees)}</dd>
          <dt>Phí chọn ghế</dt><dd>${money(p.seatFees)}</dd>
          <dt>Hành lý thêm</dt><dd>${money(p.baggageFees)}</dd>
          <dt><b>Tổng</b></dt><dd><b>${money(p.total)}</b></dd>
          <dt>Đã thu</dt><dd>${money(p.amountPaid)}</dd>
          ${p.balanceDue ? `<dt>Còn phải trả</dt><dd><b>${money(p.balanceDue)}</b></dd>` : ""}
          ${p.refunded ? `<dt>Đã hoàn</dt><dd>${money(p.refunded)}</dd>` : ""}
        </dl>
      </div>
    </div>
    <div class="card">
      <h2>Chặng bay</h2>
      <div class="table-wrap"><table>
        <thead><tr><th></th><th>Chuyến</th><th>Chặng</th><th>Khởi hành</th><th>Đến</th><th>Trạng thái</th><th>Loại vé</th><th>Hành lý</th></tr></thead>
        <tbody>${b.segments
          .map(
            (s) => `<tr>
              <td>${esc(s.segmentId)}</td>
              <td><b>${esc(s.flightNumber)}</b><div class="muted">${esc(s.airline.name)}</div></td>
              <td>${esc(s.origin.code)} → ${esc(s.destination.code)}<div class="muted">${esc(s.origin.city)} → ${esc(s.destination.city)}</div></td>
              <td class="nowrap">${ftime(s.departureTime)}</td>
              <td class="nowrap">${ftime(s.arrivalTime)}</td>
              <td>${flightBadge(s)}${s.gate ? `<div class="muted">Cổng ${esc(s.gate)}</div>` : ""}</td>
              <td>${esc(s.fareName)}</td>
              <td class="nowrap">${s.baggageAllowance.carryOnKg} kg xách tay<br>${s.baggageAllowance.checkedKg} kg ký gửi</td>
            </tr>`,
          )
          .join("")}</tbody>
      </table></div>
    </div>
    <div class="card">
      <h2>Hành khách</h2>
      <div class="table-wrap"><table>
        <thead><tr><th></th><th>Họ tên</th><th>Loại</th><th>Ngày sinh</th><th>Giấy tờ</th><th>Ghế</th><th>Hành lý thêm</th><th>Số vé</th></tr></thead>
        <tbody>${b.passengers
          .map((x) => {
            const seats = b.seats.filter((s) => s.passengerId === x.id);
            const bags = b.extraBaggage.filter((s) => s.passengerId === x.id);
            return `<tr>
              <td>${esc(x.id)}</td>
              <td>${x.title ? `${esc(x.title)} ` : ""}<b>${esc(x.lastName)}</b> ${esc(x.firstName)}</td>
              <td>${esc(PAX_TYPE[x.type] ?? x.type)}</td>
              <td class="nowrap">${fdate(x.dateOfBirth)}</td>
              <td>${x.document ? `${esc(x.document.type)} <span class="mono">${esc(x.document.number)}</span>${x.document.expiryDate ? `<div class="muted">HH ${fdate(x.document.expiryDate)}</div>` : ""}` : "—"}</td>
              <td>${seats.map((s) => `${esc(s.segmentId)}: <b>${esc(s.seatNumber)}</b>${s.fee ? ` <span class="muted">(${money(s.fee)})</span>` : ""}`).join("<br>") || "—"}</td>
              <td>${bags.map((s) => `${esc(s.segmentId)}: +${s.extraKg} kg <span class="muted">(${money(s.fee)})</span>`).join("<br>") || "—"}</td>
              <td class="mono">${esc(x.ticketNumber ?? "—")}</td>
            </tr>`;
          })
          .join("")}</tbody>
      </table></div>
    </div>
    <div class="card">
      <h2>Thanh toán</h2>
      ${
        b.payments.length
          ? `<div class="table-wrap"><table>
              <thead><tr><th>Mã giao dịch</th><th>Lúc</th><th>Phương thức</th><th class="num">Số tiền</th><th>Kết quả</th></tr></thead>
              <tbody>${b.payments
                .map(
                  (x) => `<tr>
                    <td class="mono">${esc(x.transactionId)}</td>
                    <td class="nowrap">${ts(x.createdAt)}</td>
                    <td>${esc(x.method)}${x.cardLast4 ? ` · ${esc(x.cardBrand)} •••• ${esc(x.cardLast4)}` : ""}</td>
                    <td class="num">${money(x.amount)}</td>
                    <td>${x.status === "SUCCEEDED" ? `<span class="badge b-green">Thành công</span>` : `<span class="badge b-red">Thất bại</span> <span class="muted">${esc(x.failureCode)}</span>`}</td>
                  </tr>`,
                )
                .join("")}</tbody></table></div>`
          : `<div class="empty">Chưa có giao dịch.</div>`
      }
    </div>
    ${
      b.refund
        ? `<div class="card">
            <h2>Hoàn tiền: ${money(b.refund.amount)} <span class="muted">· ${ts(b.refund.createdAt)}</span></h2>
            <div class="table-wrap"><table>
              <thead><tr><th>Chặng</th><th>Hành khách</th><th class="num">Hoàn</th><th>Quy tắc</th></tr></thead>
              <tbody>${b.refund.lines
                .map((l) => `<tr><td>${esc(l.segmentId)}</td><td>${paxName(l.passengerId)}</td><td class="num">${money(l.amount)}</td><td class="muted">${esc(REFUND_RULE[l.ruleCode] ?? l.rule)}</td></tr>`)
                .join("")}</tbody>
            </table></div>
          </div>`
        : ""
    }`;
  document.getElementById("pay")?.addEventListener("click", async () => {
    if (!confirm(`Ghi nhận đã nhận chuyển khoản ${money(p.balanceDue)} cho ${b.pnr}?`)) return;
    await act(() => api(`/bookings/${b.pnr}/pay`, { method: "BANK_TRANSFER" }), "Đã ghi nhận thanh toán");
    render();
  });
  document.getElementById("cancel")?.addEventListener("click", async () => {
    const reason = prompt(`Huỷ ${b.pnr}? Lý do (tuỳ chọn):`, "");
    if (reason === null) return;
    const r = await act(() => api(`/bookings/${b.pnr}/cancel`, { reason: reason || undefined }));
    toast(r.refund ? `Đã huỷ, hoàn ${money(r.refund.amount)}` : "Đã huỷ");
    render();
  });
}

// ------------------------------------------------------------------ flights

function flightTable(flights, { route = false } = {}) {
  return `<div class="table-wrap"><table>
    <thead><tr>
      <th>Chuyến</th>${route ? "<th>Chặng</th>" : ""}<th>Khởi hành</th><th>Đến</th><th>Trạng thái</th>
      <th class="num">Ghế trống</th>${route ? "" : `<th class="num">Giá từ</th>`}<th class="num">Khách</th><th></th>
    </tr></thead>
    <tbody>${flights
      .map(
        (f, i) => `<tr class="clickable" data-flight="${i}">
          <td><b>${esc(f.flightNumber)}</b><div class="muted">${esc(f.airline.name)} · ${esc(f.aircraft)}</div></td>
          ${route ? `<td>${esc(f.origin.code)} → ${esc(f.destination.code)}</td>` : ""}
          <td class="nowrap">${ftime(f.departureTime)}</td>
          <td class="nowrap">${ftime(f.arrivalTime)} <span class="muted">${hours(f.durationMinutes)}</span></td>
          <td>${flightBadge(f)}${f.override?.priceMultiplier ? ` <span class="badge b-blue">giá ×${f.override.priceMultiplier}</span>` : ""}${f.gate ? `<div class="muted">Cổng ${esc(f.gate)}</div>` : ""}</td>
          <td class="num nowrap">${f.cabins.map((c) => `${c.cabin === "BUSINESS" ? "TG" : "PT"} ${c.seatsAvailable}/${c.capacity}`).join("<br>")}</td>
          ${route ? "" : `<td class="num">${money(f.lowestPricePerAdult)}</td>`}
          <td class="num">${f.passengers || "—"}</td>
          <td><button type="button">Quản lý</button></td>
        </tr>`,
      )
      .join("")}</tbody></table></div>`;
}

function bindFlightRows(flights) {
  view.querySelectorAll("tr[data-flight]").forEach((tr) => tr.addEventListener("click", () => openFlight(flights[Number(tr.dataset.flight)])));
}

async function viewFlights(params) {
  const list = await airports();
  await refreshClock();
  const origin = params.get("origin") ?? "";
  const destination = params.get("destination") ?? "";
  const date = params.get("date") ?? "";
  const options = (sel) =>
    list.map((a) => `<option value="${a.code}" ${a.code === sel ? "selected" : ""}>${esc(a.code)} · ${esc(a.city)}</option>`).join("");
  const searching = origin && destination && date;
  const data = searching ? await api(`/flights?${new URLSearchParams({ origin, destination, date })}`) : await api("/flights/booked");
  view.innerHTML = `
    <h1>Chuyến bay</h1>
    <form class="filters" id="search">
      <label class="field">Đi<select name="origin" required><option value="">Chọn…</option>${options(origin || "HAN")}</select></label>
      <button type="button" id="swap" title="Đổi chiều">⇄</button>
      <label class="field">Đến<select name="destination" required><option value="">Chọn…</option>${options(destination || "SGN")}</select></label>
      <label class="field">Ngày<input type="date" name="date" value="${esc(date || todayVN())}" required></label>
      <button class="primary">Xem chuyến</button>
      ${searching ? `<button type="button" id="booked">Chuyến có khách</button>` : ""}
    </form>
    <div class="card">
      <h2>${
        searching
          ? `${esc(data.origin)} → ${esc(data.destination)} · ${fdate(data.date)} <span class="muted">(${data.flights.length} chuyến)</span>`
          : `Chuyến có khách đặt <span class="muted">(${data.flights.length})</span>`
      }</h2>
      ${
        data.flights.length
          ? flightTable(data.flights, { route: !searching })
          : `<div class="empty">${
              searching
                ? data.routeExists
                  ? "Ngày này chặng không có chuyến."
                  : "Không có đường bay thẳng giữa hai sân bay này (nội địa đi qua HAN, SGN hoặc DAD)."
                : "Chưa có chuyến nào có khách đặt. Chọn chặng và ngày ở trên để xem lịch bay."
            }</div>`
      }
    </div>`;
  bindFlightRows(data.flights);
  const form = document.getElementById("search");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = new FormData(form);
    go("/flights", { origin: f.get("origin"), destination: f.get("destination"), date: f.get("date") });
  });
  document.getElementById("swap").addEventListener("click", () => {
    [form.origin.value, form.destination.value] = [form.destination.value, form.origin.value];
  });
  document.getElementById("booked")?.addEventListener("click", () => go("/flights"));
}

async function openFlight(f) {
  const ov = f.override ?? {};
  const status = ov.status ?? (f.delayMinutes ? "DELAYED" : "SCHEDULED");
  dialog.innerHTML = `
    <div class="dlg-head">
      <h2>${esc(f.flightNumber)} · ${esc(f.origin.code)} → ${esc(f.destination.code)}</h2>
      ${flightBadge(f)}
      <button class="x" data-close aria-label="Đóng">×</button>
    </div>
    <div class="dlg-body">
      <dl class="kv" style="margin-bottom:16px">
        <dt>Mã chuyến</dt><dd class="mono">${esc(f.flightId)}</dd>
        <dt>Hãng, máy bay</dt><dd>${esc(f.airline.name)} · ${esc(f.aircraft)}</dd>
        <dt>Giờ theo lịch</dt><dd>${ftime(f.departureTime)} → ${ftime(f.arrivalTime)}</dd>
        ${f.estimatedDepartureTime ? `<dt>Giờ dự kiến</dt><dd>${ftime(f.estimatedDepartureTime)} → ${ftime(f.estimatedArrivalTime)}</dd>` : ""}
        <dt>Đặt chỗ</dt><dd>${
          f.bookings.length
            ? f.bookings.map((p) => `<a class="mono" href="#/booking/${esc(p)}" data-close>${esc(p)}</a>`).join(", ") +
              ` · <a href="#/bookings?flightId=${esc(f.flightId)}" data-close>xem tất cả</a>`
            : "Chưa có"
        }</dd>
      </dl>
      <form id="flight-form">
        <h2>Giả lập vận hành</h2>
        <div class="form-row">
          <label class="field">Trạng thái
            <select name="status">
              <option value="SCHEDULED" ${status === "SCHEDULED" ? "selected" : ""}>Đúng lịch</option>
              <option value="DELAYED" ${status === "DELAYED" ? "selected" : ""}>Trễ</option>
              <option value="CANCELLED" ${status === "CANCELLED" ? "selected" : ""}>Huỷ chuyến</option>
            </select>
          </label>
          <label class="field">Trễ (phút)<input type="number" name="delayMinutes" min="0" max="1440" step="5" value="${ov.delayMinutes ?? 0}" style="width:110px"></label>
          <label class="field">Cổng<input name="gate" maxlength="5" value="${esc(ov.gate ?? "")}" placeholder="${esc(f.gate ?? "tự động")}" style="width:100px"></label>
          <label class="field">Hệ số giá<input type="number" name="priceMultiplier" min="0.1" max="10" step="0.05" value="${ov.priceMultiplier ?? 1}" style="width:100px"></label>
        </div>
        <p class="muted" style="margin-top:0">Huỷ chuyến: khách huỷ đặt chỗ sẽ được hoàn 100%. Hệ số giá chỉ áp dụng cho báo giá mới.</p>
        <div class="toolbar">
          <button class="primary">Lưu</button>
          ${f.override ? `<button type="button" id="clear-ov">Khôi phục mặc định</button>` : ""}
        </div>
      </form>
      <h2>Sơ đồ ghế</h2>
      <div id="seatmap" class="muted">Đang tải…</div>
    </div>`;
  dialog.showModal();
  dialog.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", () => dialog.close()));

  const save = async (body) => {
    const r = await act(() => api(`/flights/${encodeURIComponent(f.flightId)}`, body));
    toast(r.affectedBookings.length ? `Đã lưu · ${r.affectedBookings.length} đặt chỗ bị ảnh hưởng` : "Đã lưu");
    dialog.close();
    render();
  };
  const form = document.getElementById("flight-form");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const st = fd.get("status");
    if (st === "CANCELLED" && status !== "CANCELLED" && !confirm(`Huỷ chuyến ${f.flightNumber}?`)) return;
    save({
      status: st,
      delayMinutes: st === "DELAYED" ? Number(fd.get("delayMinutes")) : 0,
      gate: fd.get("gate"),
      priceMultiplier: Number(fd.get("priceMultiplier")) || 1,
    });
  });
  document.getElementById("clear-ov")?.addEventListener("click", () => save({ clear: true }));

  try {
    const map = await api(`/flights/${encodeURIComponent(f.flightId)}/seats`);
    document.getElementById("seatmap").outerHTML = seatMapHtml(map);
  } catch (e) {
    document.getElementById("seatmap").textContent = e.message;
  }
}

function seatMapHtml(map) {
  return `<div class="seatmap-cabins">${map.cabins
    .map((c) => {
      const blocks = c.layout.split(" | ");
      const rows = c.rows
        .map((r) => {
          const xl = c.extraLegroomRows.includes(r.row) ? " xl" : "";
          const cells = blocks
            .map((b) => [...b].map((l) => `<span class="s${r.occupied.includes(l) ? " o" : ""}${xl}" title="${r.row}${l}"></span>`).join(""))
            .join(`<span class="gap"></span>`);
          return `<div class="row"><span class="rn">${r.row}</span>${cells}</div>`;
        })
        .join("");
      return `<div><div style="margin-bottom:6px"><b>${c.cabin === "BUSINESS" ? "Thương gia" : "Phổ thông"}</b> <span class="muted">${c.seatsAvailable} ghế trống · ${esc(c.layout)}</span></div><div class="seatmap">${rows}</div></div>`;
    })
    .join("")}</div>
    <p class="muted">Ô xanh: trống · ô xám: có người · viền xanh: hàng rộng chân/thoát hiểm.</p>`;
}

// ------------------------------------------------------------------- system

async function viewSystem() {
  const [stats, rules] = await Promise.all([api("/stats"), api("/fare-rules")]);
  refreshClock(stats);
  const mcpUrl = `${location.origin}${BASE.replace(/\/admin$/, "")}/mcp`;
  view.innerHTML = `
    <h1>Hệ thống</h1>
    <div class="grid cols-2">
      <div class="card">
        <h2>Đồng hồ giả lập</h2>
        <p>Giờ hệ thống: <b>${ts(stats.now)}</b>${stats.clockOffsetMinutes ? ` <span class="badge b-amber">lệch ${duration(stats.clockOffsetMinutes)}</span>` : ""}</p>
        <p class="muted">Tua đồng hồ để thử giữ chỗ hết hạn, giá sát ngày bay, trạng thái chuyến (lên máy bay, cất cánh…).</p>
        <div class="toolbar">
          ${[[30, "+30 phút"], [120, "+2 giờ"], [1440, "+1 ngày"], [10080, "+7 ngày"]].map(([m, l]) => `<button data-advance="${m}">${l}</button>`).join("")}
          <button id="reset-clock" ${stats.clockOffsetMinutes ? "" : "disabled"}>Về giờ thật</button>
        </div>
        <form class="toolbar" id="custom-clock">
          <label class="field">Tua thêm (phút, âm để lùi)<input type="number" name="minutes" step="1" style="width:160px" required></label>
          <button>Tua</button>
        </form>
      </div>
      <div class="card">
        <h2>Kết nối MCP</h2>
        <dl class="kv">
          <dt>Endpoint</dt><dd class="mono">${esc(mcpUrl)}</dd>
          <dt>Giao thức</dt><dd>Streamable HTTP (stateless), POST</dd>
          <dt>Xác thực</dt><dd>Header <span class="mono">Authorization: Bearer &lt;MCP_AUTH_TOKEN&gt;</span> nếu server có đặt token</dd>
        </dl>
        <h2 style="margin-top:20px">Xoá dữ liệu</h2>
        <p class="muted">Xoá toàn bộ đặt chỗ, chỉnh sửa chuyến bay và độ lệch đồng hồ. Lịch bay vẫn giữ nguyên vì được sinh tự động.</p>
        <button class="danger" id="reset-data">Xoá toàn bộ dữ liệu</button>
      </div>
    </div>
    <div class="card">
      <h2>Loại vé</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>Mã</th><th>Tên</th><th>Khoang</th><th class="num">Xách tay</th><th class="num">Ký gửi</th><th>Hoàn vé</th><th class="num">Phí đổi</th><th>Chọn ghế</th><th>Hãng bán</th></tr></thead>
        <tbody>${rules.fareFamilies
          .map(
            (r) => `<tr>
              <td class="mono">${esc(r.fareCode)}</td><td>${esc(r.name)}</td><td>${r.cabin === "BUSINESS" ? "Thương gia" : "Phổ thông"}</td>
              <td class="num">${r.carryOnKg} kg</td><td class="num">${r.checkedBaggageKg} kg</td>
              <td>${r.refundable ? `Có, phí ${money(r.refundFeePerPassengerPerSegment)}` : "Không (chỉ hoàn thuế, phí)"}</td>
              <td class="num">${money(r.changeFee)}</td>
              <td>${{ PAID: "Mất phí", STANDARD_FREE: "Ghế thường miễn phí", FREE: "Miễn phí" }[r.seatSelection]}</td>
              <td>${r.offeredBy.join(", ")}</td>
            </tr>`,
          )
          .join("")}</tbody>
      </table></div>
      <ul class="muted">
        <li>Trẻ em (2–11 tuổi) trả 75% giá vé người lớn, em bé (dưới 2 tuổi, ngồi lòng, không có ghế) 10%.</li>
        <li>Thuế: VAT 10% trên giá vé + phí sân bay mỗi chặng (nội địa 100.000 ₫, quốc tế 450.000 ₫; em bé 0 / 150.000 ₫).</li>
        <li>Chặng quốc tế: phí chọn ghế ×1,5, hành lý thêm ×2.</li>
        <li>Hành lý thêm (nội địa): 10 kg 150.000 ₫ · 15 kg 200.000 ₫ · 20 kg 250.000 ₫ · 30 kg 350.000 ₫ · 40 kg 450.000 ₫.</li>
        <li>Đặt chỗ chưa thanh toán được giữ trong thời gian HOLD_MINUTES (mặc định 30 phút) rồi hết hạn. Đặt chỗ, chọn ghế đóng 45 phút trước giờ bay.</li>
        <li>Vé không hoàn chỉ được trả lại thuế và phí sân bay. Chuyến bị hãng huỷ được hoàn 100%.</li>
      </ul>
    </div>`;
  const travel = async (body, msg) => {
    const r = await act(() => api("/clock", body));
    toast(`${msg}${r.holdsExpired ? ` · ${r.holdsExpired} giữ chỗ hết hạn` : ""}`);
    render();
  };
  view.querySelectorAll("[data-advance]").forEach((b) =>
    b.addEventListener("click", () => travel({ advanceMinutes: Number(b.dataset.advance) }, `Đã tua ${b.textContent}`)),
  );
  document.getElementById("reset-clock").addEventListener("click", () => travel({ reset: true }, "Đã về giờ thật"));
  document.getElementById("custom-clock").addEventListener("submit", (e) => {
    e.preventDefault();
    const m = Number(new FormData(e.target).get("minutes"));
    if (m) travel({ advanceMinutes: m }, `Đã tua ${m} phút`);
  });
  document.getElementById("reset-data").addEventListener("click", async () => {
    if (prompt('Gõ "XOA" để xác nhận xoá toàn bộ dữ liệu:') !== "XOA") return;
    const r = await act(() => api("/reset", { confirm: true }));
    toast(`Đã xoá ${r.bookingsRemoved} đặt chỗ`);
    render();
  });
}

render();
