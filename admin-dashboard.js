async function loadMasterDashboard() {
  const token = sessionStorage.getItem("sct_admin_token");

  if (!token) {
    window.location.href = "/admin-login.html";
    return;
  }

  try {
    const response = await fetch(
      `${API_BASE_URL}/api/admin/dashboard`,
      {
        headers: {
          Authorization: `Bearer ${token}`
        }
      }
    );

    if (!response.ok) {
      throw new Error("Dashboard access denied");
    }

    const data = await response.json();

    const totals = {
      count: 0,
      success: 0,
      pending: 0,
      failed: 0
    };

    for (const item of data.stats || []) {
      totals.count += item.count;

      if (item._id === "success") {
        totals.success = item.count;
      }
      if (item._id === "pending") {
        totals.pending = item.count;
      }
      if (item._id === "failed") {
        totals.failed = item.count;
      }
    }

    document.getElementById("total").textContent =
      totals.count;

    document.getElementById("success").textContent =
      totals.success;

    document.getElementById("pending").textContent =
      totals.pending;

    document.getElementById("failed").textContent =
      totals.failed;

  } catch (error) {
    console.error(error.message);
  }
}

function adminLogout() {
  sessionStorage.removeItem("sct_admin_token");
  window.location.href = "/admin-login.html";
}

loadMasterDashboard();
