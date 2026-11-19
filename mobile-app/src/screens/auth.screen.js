export function renderAuthScreen(state) {
  const isRegister = state.authMode === "register";
  return `<main class="auth-page d-flex align-items-center justify-content-center min-vh-100 p-3">
    <section class="auth-card card border-0 shadow-lg rounded-4 p-4 p-md-5" aria-labelledby="auth-title">
      <div class="card-body p-0">
        <a class="brand auth-brand mb-4 d-inline-flex align-items-center text-decoration-none" href="/" aria-label="Hubly">
          <span class="brand-mark"><span aria-hidden="true">⚡</span></span>
          <span class="brand-name">hubly<span>.</span><small>SMART MOBILITY</small></span>
        </a>
        <p class="eyebrow text-uppercase fw-bold text-success mb-1">SMART E-MOBILITY HUB · ĐHQG-HCM</p>
        <h1 id="auth-title" class="h3 fw-bold mb-2">${isRegister ? "Tạo tài khoản Hubly" : "Chào mừng trở lại"}</h1>
        <p class="auth-description text-secondary mb-4">Đăng nhập để tìm Hub gần bạn và quản lý hành trình xanh.</p>
        <form id="auth-form" class="auth-form">
          ${isRegister ? `<div class="mb-2">
            <label for="auth-name" class="form-label fw-semibold">Tên hiển thị</label>
            <input id="auth-name" class="form-control" name="displayName" autocomplete="name" minlength="2" maxlength="80" placeholder="Nguyễn Văn A" required />
          </div>` : ""}
          <div class="mb-2">
            <label for="auth-email" class="form-label fw-semibold">Email</label>
            <input id="auth-email" class="form-control" name="email" type="email" autocomplete="email" maxlength="254" placeholder="sinhvien@hcmut.edu.vn" required />
          </div>
          <div class="mb-2">
            <label for="auth-password" class="form-label fw-semibold">Mật khẩu</label>
            <input id="auth-password" class="form-control" name="password" type="password" autocomplete="${isRegister ? "new-password" : "current-password"}" minlength="${isRegister ? "10" : "1"}" maxlength="72" required />
          </div>
          ${isRegister ? '<p class="auth-hint form-text text-muted mb-2">Mật khẩu cần ít nhất 10 ký tự. Tài khoản mới được cấp 100 điểm uy tín.</p>' : ""}
          ${state.authError ? `<div class="auth-error alert alert-danger py-2 px-3 small mb-2" role="alert">${escapeHtml(state.authError)}</div>` : ""}
          <button class="button button-primary button-wide btn btn-success w-100 py-2 fw-semibold mt-2" type="submit" ${state.authSubmitting ? "disabled" : ""}>${state.authSubmitting ? "Đang xử lý..." : isRegister ? "Tạo tài khoản" : "Đăng nhập"}</button>
        </form>
        <p class="auth-switch d-flex align-items-center justify-content-center gap-2 my-3">
          <span>${isRegister ? "Đã có tài khoản?" : "Bạn chưa có tài khoản?"}</span>
          <button class="text-button btn btn-link p-0 text-success fw-semibold text-decoration-none" type="button" data-action="auth-mode" data-mode="${isRegister ? "login" : "register"}">${isRegister ? "Đăng nhập" : "Tạo tài khoản"}</button>
        </p>
        <p class="auth-privacy text-muted text-center border-top pt-3 mb-0">Vị trí chỉ được dùng khi bạn chủ động yêu cầu tìm Hub. Bạn có thể xóa vị trí đã chia sẻ bất cứ lúc nào.</p>
      </div>
    </section>
  </main>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}
