// Convert D1 rows (snake_case columns) into the camelCase shapes the React app
// expects. Used by both list and single-record endpoints so the two never
// drift apart.

type Row = Record<string, unknown>;

export async function nextTenantNumber(
  db: { prepare: (sql: string) => { bind: (...args: unknown[]) => { first: <T>() => Promise<T | null> }; first: <T>() => Promise<T | null> } },
  leaseId?: string,
): Promise<string> {
  if (leaseId) {
    const coTenant = await db.prepare(
      `SELECT t.tenant_number FROM tenants t
         JOIN lease_tenants lt ON lt.tenant_id = t.id
        WHERE lt.lease_id = ? AND t.tenant_number IS NOT NULL LIMIT 1`
    ).bind(leaseId).first<{ tenant_number: string }>();
    if (coTenant?.tenant_number) return coTenant.tenant_number;
  }
  const row = await db.prepare(
    `SELECT tenant_number FROM tenants WHERE tenant_number IS NOT NULL ORDER BY tenant_number DESC LIMIT 1`
  ).first<{ tenant_number: string }>();
  let seq = 1;
  if (row?.tenant_number) {
    const m = row.tenant_number.match(/(\d+)$/);
    if (m) seq = parseInt(m[1], 10) + 1;
  }
  return `MHD-${String(seq).padStart(4, '0')}`;
}

export async function syncLeaseTenantsNumber(env: { DB: { prepare: (sql: string) => { bind: (...args: unknown[]) => { all: <T>() => Promise<{ results: T[] }>; run: () => Promise<unknown> }; first: <T>() => Promise<T | null> } } }, leaseId: string): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.tenant_number FROM tenants t
       JOIN lease_tenants lt ON lt.tenant_id = t.id
      WHERE lt.lease_id = ?`
  ).bind(leaseId).all<{ id: string; tenant_number: string | null }>();
  if (results.length < 2) return;
  const existing = results.find(r => r.tenant_number);
  if (!existing) return;
  for (const r of results) {
    if (r.tenant_number !== existing.tenant_number) {
      await env.DB.prepare('UPDATE tenants SET tenant_number = ? WHERE id = ?')
        .bind(existing.tenant_number, r.id).run();
    }
  }
}

export function serializeProperty(r: Row) {
  return {
    id: r.id,
    name: r.name,
    address: r.address,
    city: r.city,
    state: r.state,
    zipCode: r.zip_code,
    type: r.type,
    description: r.description ?? undefined,
    image: r.photo_drive_id ? `/api/photo/${r.photo_drive_id}` : undefined,
    purchaseDate: r.purchase_date ?? undefined,
    purchasePrice: r.purchase_price ?? undefined,
    landValue: r.land_value ?? undefined,
    priorDepreciation: r.prior_depreciation ?? undefined,
    driveFolderId: r.drive_folder_id ?? undefined,
    lateFeeAmount: r.late_fee_amount ?? undefined,
    lateFeeType: (r.late_fee_type as string) || 'flat',
    lateFeeGraceDays: r.late_fee_grace_days != null ? Number(r.late_fee_grace_days) : 5,
    lateFeeJurisdiction: r.late_fee_jurisdiction ?? undefined,
    lateFeeEffectiveDate: r.late_fee_effective_date ?? undefined,
  };
}

export function serializeUtilityAccount(r: Row) {
  return {
    id: r.id,
    propertyId: r.property_id,
    unitId: r.unit_id ?? undefined,
    type: r.type,
    provider: r.provider ?? undefined,
    accountNumber: r.account_number ?? undefined,
    loginUrl: r.login_url ?? undefined,
    notes: r.notes ?? undefined,
  };
}

export function serializeUnit(r: Row) {
  return {
    id: r.id,
    propertyId: r.property_id,
    unitNumber: r.unit_number,
    bedrooms: r.bedrooms,
    bathrooms: r.bathrooms,
    squareFeet: r.square_feet,
    monthlyRent: r.monthly_rent,
    status: r.status,
    description: r.description ?? undefined,
  };
}

export function serializeTenant(r: Row) {
  const hasEmergency =
    r.emergency_contact_name || r.emergency_contact_phone || r.emergency_contact_relationship;
  return {
    id: r.id,
    tenantNumber: r.tenant_number ?? undefined,
    firstName: r.first_name,
    lastName: r.last_name,
    preferredName: r.preferred_name ?? undefined,
    email: r.email ?? undefined,
    phone: r.phone ?? undefined,
    notes: r.notes ?? undefined,
    emergencyContact: hasEmergency
      ? {
          name: r.emergency_contact_name ?? '',
          phone: r.emergency_contact_phone ?? '',
          relationship: r.emergency_contact_relationship ?? '',
        }
      : undefined,
    address: (r.address_line1 || r.address_line2 || r.city || r.state || r.zip)
      ? {
          line1: r.address_line1 ?? '',
          line2: r.address_line2 ?? '',
          city: r.city ?? '',
          state: r.state ?? '',
          zip: r.zip ?? '',
        }
      : undefined,
    photoUrl: r.photo_drive_id ? `/api/photo/${r.photo_drive_id}` : null,
    hasLogin: !!r.user_id,
    verified: !!r.last_login_at,
  };
}

export function serializeHouseholdMember(r: Row) {
  return {
    id: r.id,
    leaseId: r.lease_id,
    name: r.name,
    phone: r.phone ?? null,
    relationship: r.relationship ?? null,
    createdAt: r.created_at,
  };
}

/**
 * A tenant as the portal may see them. Identical to serializeTenant minus
 * `notes`, which is Belle's private note about the person and is never shown
 * to the tenant or to a realtor.
 */
export function serializePortalTenant(r: Row) {
  // An ALLOWLIST, deliberately, not `serializeTenant` minus notes. Stripping one
  // field fails open: the day someone adds a field to serializeTenant, it would
  // appear in the portal for tenants and realtors without anyone deciding that.
  // Naming what may be shown means a new field stays private until someone
  // chooses otherwise. `notes` is the owner's private note and is absent here.
  const full = serializeTenant(r) as Record<string, unknown>;
  return {
    id: full.id,
    firstName: full.firstName,
    lastName: full.lastName,
    preferredName: full.preferredName,
    email: full.email,
    phone: full.phone,
    emergencyContact: full.emergencyContact,
    photoUrl: r.photo_drive_id ? `/api/photo/${r.photo_drive_id}` : null,
  };
}

export function serializeLease(r: Row) {
  return {
    id: r.id,
    unitId: r.unit_id ?? undefined,
    propertyId: r.property_id ?? undefined,
    leaseType: (r.lease_type as string) || 'fixed',
    startDate: r.start_date ?? undefined,
    endDate: r.end_date ?? undefined,
    monthlyRent: r.monthly_rent ?? 0,
    securityDeposit: r.security_deposit ?? 0,
    // Null (column absent / never set) is treated as paid, matching the DB default.
    moveInFeePaid: r.move_in_fee_paid !== 0,
    moveInFeePaidDate: r.move_in_fee_paid_date ?? undefined,
    moveInFeeMethod: r.move_in_fee_method ?? undefined,
    moveInFeeReceiptDocumentId: r.move_in_fee_receipt_document_id ?? undefined,
    depositAmount: r.deposit_amount ?? 0,
    depositPaid: !!r.deposit_paid,
    depositPaidDate: r.deposit_paid_date ?? undefined,
    depositMethod: r.deposit_method ?? undefined,
    status: r.status ?? 'active',
    needsReview: !!r.needs_review,
    notes: r.notes ?? undefined,
    // Why the tenancy ended (recorded when the office terminates it).
    endReason: r.end_reason ?? undefined,
    // Where they lived, snapshotted at termination so history survives even if
    // the unit is later renamed or deleted.
    endedPropertyLabel: r.ended_property_label ?? undefined,
    endedUnitLabel: r.ended_unit_label ?? undefined,
    // Filled in by the leases endpoints, which join lease_tenants.
    tenantIds: (r.tenantIds as string[]) ?? [],
    // Filled in by the leases endpoints, which join lease_pauses.
    pauses: (r.pauses as { pausedAt: string; resumedAt?: string }[]) ?? [],
    rentDueDay: r.rent_due_day != null ? Number(r.rent_due_day) : undefined,
    renewedFromLeaseId: r.renewed_from_lease_id ?? undefined,
    renewalGeneratedAt: r.renewal_generated_at ?? undefined,
    previousRent: r.previous_rent != null ? Number(r.previous_rent) : undefined,
    renewalStatus: (r.renewal_status as string) ?? 'approved',
    lateFeeEnabled: !!r.late_fee_enabled,
  };
}

/**
 * A lease as the portal may see it. An ALLOWLIST, like serializePortalTenant:
 * `notes` is the owner's private note about the tenancy (late history, eviction
 * commentary) and is never shown to the tenant or a realtor. Naming the shown
 * fields means a new column on serializeLease stays private until someone
 * chooses to expose it.
 */
export function serializePortalLease(r: Row) {
  const full = serializeLease(r) as Record<string, unknown>;
  return {
    id: full.id,
    unitId: full.unitId,
    propertyId: full.propertyId,
    leaseType: full.leaseType,
    startDate: full.startDate,
    endDate: full.endDate,
    monthlyRent: full.monthlyRent,
    securityDeposit: full.securityDeposit,
    status: full.status,
    // The tenant's own pause history, not private: without it the portal would
    // show a month the owner paused as unpaid. The endpoint fills r.pauses in.
    pauses: full.pauses,
    // Renewal fields needed by leasesOwingMonth for overlap de-duplication.
    renewalStatus: full.renewalStatus,
    renewedFromLeaseId: full.renewedFromLeaseId,
    rentDueDay: full.rentDueDay,
  };
}

export function serializePayment(r: Row) {
  return {
    id: r.id,
    leaseId: r.lease_id ?? undefined,
    paidByTenantId: r.paid_by_tenant_id ?? undefined,
    amount: r.amount,
    dueDate: r.due_date,
    paidDate: r.paid_date ?? undefined,
    receivedDate: r.received_date ?? undefined,
    status: r.status,
    month: r.month,
    year: r.year,
    notes: r.notes ?? undefined,
    paymentMethod: r.payment_method ?? undefined,
    uploadedBy: r.uploaded_by ?? undefined,
    uploadedAt: r.uploaded_at ?? undefined,
    receiptDocumentId: r.receipt_document_id ?? undefined,
    type: r.type ?? 'payment',
    creditReason: r.credit_reason ?? undefined,
  };
}

export function serializeAllocation(r: Row) {
  return {
    id: r.id,
    paymentId: r.payment_id,
    leaseId: r.lease_id,
    month: r.month,
    year: r.year,
    amount: r.amount,
    type: r.type ?? 'rent',
    createdAt: r.created_at ?? undefined,
  };
}

export function serializeLateFee(r: Row) {
  return {
    id: r.id,
    leaseId: r.lease_id,
    tenantId: r.tenant_id ?? undefined,
    propertyId: r.property_id ?? undefined,
    unitId: r.unit_id ?? undefined,
    month: r.month,
    year: r.year,
    amount: r.amount,
    assessedDate: r.assessed_date,
    status: r.status,
    waivedAt: r.waived_at ?? undefined,
    waivedBy: r.waived_by ?? undefined,
    waiveReason: r.waive_reason ?? undefined,
    notes: r.notes ?? undefined,
    createdBy: r.created_by,
    createdAt: r.created_at ?? undefined,
  };
}

export function serializeExpense(r: Row) {
  return {
    id: r.id,
    propertyId: r.property_id,
    unitId: r.unit_id ?? undefined,
    category: r.category,
    amount: r.amount,
    date: r.date,
    description: r.description,
    vendor: r.vendor ?? undefined,
    isRecurring: !!r.is_recurring,
    recurringFrequency: r.recurring_frequency ?? undefined,
    // Deductible interest portion of a mortgage payment (principal is not).
    interestAmount: r.interest_amount ?? undefined,
    // Receipt image (served from Drive via the photo route), null when none.
    receiptUrl: r.receipt_drive_id ? `/api/photo/${r.receipt_drive_id}` : null,
    capitalProjectId: r.capital_project_id ?? undefined,
    tier: r.tier ?? undefined,
    paymentAccount: r.payment_account ?? undefined,
    expenseType: r.expense_type ?? undefined,
    classificationStatus: r.classification_status ?? undefined,
    recoveryYears: r.recovery_years != null ? Number(r.recovery_years) : undefined,
  };
}

export function serializeCapitalProject(r: Row, totalCost = 0, expenseCount = 0) {
  return {
    id: r.id,
    name: r.name,
    propertyId: r.property_id,
    unitId: r.unit_id ?? undefined,
    description: r.description ?? undefined,
    status: r.status,
    startDate: r.start_date ?? undefined,
    completionDate: r.completion_date ?? undefined,
    budget: r.budget ?? undefined,
    driveFolderId: r.drive_folder_id ?? undefined,
    createdBy: r.created_by ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    recoveryYears: r.recovery_years ?? undefined,
    placedInServiceDate: r.placed_in_service_date ?? undefined,
    priorDepreciation: r.prior_depreciation ?? undefined,
    totalCost,
    expenseCount,
  };
}

/** Parse a JSON text column into an array, tolerating null and bad data. */
function parseJsonArray<T>(value: unknown): T[] {
  if (typeof value !== 'string' || value.trim() === '') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

/** Normalize invoice_drive_ids: handles both bare strings ["driveId"] and full objects [{id,name,contentType}]. */
function parseInvoiceDriveIds(value: unknown): { id: string; name: string; contentType: string }[] {
  const raw = parseJsonArray<string | { id: string; name: string; contentType: string }>(value);
  return raw.map(item => {
    if (typeof item === 'string') {
      return { id: item, name: 'Invoice', contentType: 'image/jpeg' };
    }
    return item as { id: string; name: string; contentType: string };
  });
}

export type AvailabilityWindow = { date: string; start: string; end: string };

export function serializeMaintenance(r: Row) {
  return {
    id: r.id,
    propertyId: r.property_id ?? undefined,
    unitId: r.unit_id ?? undefined,
    tenantId: r.tenant_id ?? undefined,
    title: r.title as string,
    description: r.description ?? undefined,
    category: r.category ?? undefined,
    priority: r.priority ?? 'medium',
    status: r.status ?? 'submitted',
    cost: r.cost ?? 0,
    vendor: r.vendor ?? undefined,
    reportedDate: r.reported_date ?? undefined,
    resolvedDate: r.resolved_date ?? undefined,
    notes: r.notes ?? undefined,
    // Maintenance portal fields.
    assignedHandymanId: r.assigned_handyman_id ?? undefined,
    // Assigned handyman's name/company, embedded when the query joins handymen,
    // so the UI never depends on a separately-loaded roster to show who is assigned.
    assignedHandymanName: r.handyman_name ?? undefined,
    assignedHandymanCompany: r.handyman_company ?? undefined,
    scheduledFor: r.scheduled_for ?? undefined,
    availability: parseJsonArray<AvailabilityWindow>(r.availability),
    paidAt: r.paid_at ?? undefined,
    createdBy: r.created_by ?? undefined,
    photoUrl: r.photo_drive_id ? `/api/photo/${r.photo_drive_id}` : null,
    needsApproval: !!r.needs_approval,
    approvedAt: r.approved_at ?? undefined,
    reportedCost: r.reported_cost ?? undefined,
    completionPhotoUrl: r.completion_photo_drive_id ? `/api/photo/${r.completion_photo_drive_id}` : null,
    workReportDriveId: r.work_report_drive_id ?? undefined,
    workReportUrl: r.work_report_drive_id ? `/api/documents/download/${r.work_report_drive_id}` : null,
    // Invoice workflow fields.
    invoiceNumber: r.invoice_number ?? undefined,
    invoiceDate: r.invoice_date ?? undefined,
    invoiceLaborAmount: r.invoice_labor_amount ?? undefined,
    invoiceMaterialAmount: r.invoice_material_amount ?? undefined,
    invoiceTotalAmount: r.invoice_total_amount ?? undefined,
    invoiceNotes: r.invoice_notes ?? undefined,
    invoiceDriveIds: parseInvoiceDriveIds(r.invoice_drive_ids),
    invoiceSubmittedAt: r.invoice_submitted_at ?? undefined,
    invoiceApprovedAt: r.invoice_approved_at ?? undefined,
    invoiceApprovedBy: r.invoice_approved_by ?? undefined,
    invoiceRejectionReason: r.invoice_rejection_reason ?? undefined,
    warrantyCovered: !!r.warranty_covered,
    warrantyApplianceId: r.warranty_appliance_id ?? undefined,
    // Timestamps (unix epoch).
    createdAt: r.created_at ?? undefined,
  };
}

export function serializeHandyman(r: Row) {
  return {
    id: r.id,
    userId: r.user_id ?? undefined,
    name: r.name,
    companyName: r.company_name ?? undefined,
    phone: r.phone ?? undefined,
    email: r.email ?? undefined,
    address: r.address ?? undefined,
    city: r.city ?? undefined,
    state: r.state ?? undefined,
    zipCode: r.zip_code ?? undefined,
    trades: parseJsonArray<string>(r.trades),
    isActive: !!r.is_active,
    // Whether this handyman already has a portal login (Invite vs Resend).
    hasLogin: !!r.user_id,
    // Present only when the query joins user.image (the handyman "me" endpoint
    // and the admin roster do; the plain roster serialize leaves it null).
    photoUrl: r.image ? `/api/photo/${r.image}` : null,
  };
}

export function serializeVendor(r: Row) {
  return {
    id: r.id,
    name: r.name,
    companyName: r.company_name ?? undefined,
    handymanId: r.handyman_id ?? undefined,
    isActive: !!r.is_active,
  };
}

export function serializeDocument(r: Row) {
  return {
    id: r.id,
    name: r.name,
    contentType: r.content_type ?? undefined,
    size: r.size ?? 0,
    propertyId: r.property_id ?? undefined,
    tenantId: r.tenant_id ?? undefined,
    driveFileId: r.drive_file_id,
    createdAt: r.created_at,
  };
}

export function serializeDocumentTemplate(r: Row) {
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    description: r.description ?? undefined,
    driveFileId: r.drive_file_id,
    contentType: r.content_type ?? undefined,
    size: r.size ?? 0,
    uploadedBy: r.uploaded_by ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function serializeEmailTemplate(r: Row) {
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    subject: r.subject ?? '',
    previewText: r.preview_text ?? undefined,
    bodyHtml: r.body_html ?? '',
    isSystem: !!r.is_system,
    createdBy: r.created_by ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function serializeEmailCampaign(r: Row) {
  let recipientFilter: unknown = undefined;
  if (typeof r.recipient_filter === 'string' && r.recipient_filter) {
    try { recipientFilter = JSON.parse(r.recipient_filter); } catch { recipientFilter = undefined; }
  }
  return {
    id: r.id,
    name: r.name,
    category: r.category,
    subject: r.subject ?? '',
    previewText: r.preview_text ?? undefined,
    bodyHtml: r.body_html ?? '',
    templateId: r.template_id ?? undefined,
    recipientFilter,
    status: r.status ?? 'draft',
    scheduledAt: r.scheduled_at ?? undefined,
    recipientCount: r.recipient_count ?? 0,
    sentCount: r.sent_count ?? 0,
    failedCount: r.failed_count ?? 0,
    sentAt: r.sent_at ?? undefined,
    createdBy: r.created_by ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function serializeIncome(r: Row) {
  return {
    id: r.id,
    propertyId: r.property_id,
    unitId: r.unit_id ?? undefined,
    tenantId: r.tenant_id ?? undefined,
    source: r.source,
    amount: r.amount,
    date: r.date,
    description: r.description,
    paymentMethod: r.payment_method ?? undefined,
    relatedPaymentId: r.related_payment_id ?? undefined,
  };
}

export function serializeDepositReturn(r: Row) {
  return {
    id: r.id,
    leaseId: r.lease_id,
    tenantId: r.tenant_id ?? undefined,
    propertyId: r.property_id ?? undefined,
    unitId: r.unit_id ?? undefined,
    depositAmount: r.deposit_amount,
    moveOutDate: r.move_out_date,
    deadlineDate: r.deadline_date,
    status: r.status,
    totalDeductions: r.total_deductions,
    refundAmount: r.refund_amount,
    refundDate: r.refund_date ?? undefined,
    refundMethod: r.refund_method ?? undefined,
    notes: r.notes ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function serializeDepositDeduction(r: Row) {
  return {
    id: r.id,
    depositReturnId: r.deposit_return_id,
    category: r.category,
    description: r.description,
    amount: r.amount,
    createdAt: r.created_at,
  };
}

export function serializeInspection(r: Row) {
  return {
    id: r.id,
    propertyId: r.property_id ?? undefined,
    unitId: r.unit_id ?? undefined,
    leaseId: r.lease_id ?? undefined,
    tenantId: r.tenant_id ?? undefined,
    type: r.type,
    inspectionDate: r.inspection_date,
    inspectorName: r.inspector_name ?? undefined,
    status: r.status,
    notes: r.notes ?? undefined,
    driveFileId: r.drive_file_id ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function serializeInspectionItem(r: Row) {
  return {
    id: r.id,
    inspectionId: r.inspection_id,
    room: r.room,
    item: r.item,
    condition: r.condition,
    notes: r.notes ?? undefined,
    photoDriveId: r.photo_drive_id ?? undefined,
    createdAt: r.created_at,
  };
}

export function serializeNotice(r: Row) {
  return {
    id: r.id,
    propertyId: r.property_id ?? undefined,
    unitId: r.unit_id ?? undefined,
    leaseId: r.lease_id ?? undefined,
    tenantId: r.tenant_id ?? undefined,
    type: r.type,
    title: r.title,
    body: r.body,
    noticeDate: r.notice_date,
    deliveryMethod: r.delivery_method ?? undefined,
    deliveredAt: r.delivered_at ?? undefined,
    acknowledgedAt: r.acknowledged_at ?? undefined,
    status: r.status,
    driveFileId: r.drive_file_id ?? undefined,
    createdBy: r.created_by ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function serializeEviction(r: Row) {
  return {
    id: r.id,
    tenantId: r.tenant_id,
    leaseId: r.lease_id ?? undefined,
    propertyId: r.property_id ?? undefined,
    unitId: r.unit_id ?? undefined,
    status: r.status,
    reason: r.reason,
    reasonNotes: r.reason_notes ?? undefined,
    noticeServedDate: r.notice_served_date ?? undefined,
    filedDate: r.filed_date ?? undefined,
    courtDate: r.court_date ?? undefined,
    judgmentDate: r.judgment_date ?? undefined,
    vacateByDate: r.vacate_by_date ?? undefined,
    completedDate: r.completed_date ?? undefined,
    lawyerName: r.lawyer_name ?? undefined,
    lawyerPhone: r.lawyer_phone ?? undefined,
    caseNumber: r.case_number ?? undefined,
    courtName: r.court_name ?? undefined,
    judgmentResult: r.judgment_result ?? undefined,
    notes: r.notes ?? undefined,
    createdBy: r.created_by ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function serializeEvictionCost(r: Row) {
  return {
    id: r.id,
    evictionId: r.eviction_id,
    description: r.description,
    amount: Number(r.amount),
    costDate: r.cost_date,
    category: r.category,
    notes: r.notes ?? undefined,
    createdAt: r.created_at,
  };
}

export function serializeAppliance(r: Row) {
  return {
    id: r.id,
    propertyId: r.property_id,
    unitId: r.unit_id ?? undefined,
    type: r.type,
    brand: r.brand ?? undefined,
    modelNumber: r.model_number ?? undefined,
    serialNumber: r.serial_number ?? undefined,
    purchaseDate: r.purchase_date ?? undefined,
    warrantyExpiration: r.warranty_expiration ?? undefined,
    condition: r.condition ?? 'good',
    notes: r.notes ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function serializeTask(r: Row) {
  return {
    id: r.id,
    title: r.title,
    description: r.description ?? undefined,
    category: r.category,
    status: r.status,
    priority: r.priority,
    waitingFor: r.waiting_for ?? undefined,
    assignedTo: r.assigned_to ?? undefined,
    assignedToName: r.assigned_to_name ?? undefined,
    createdBy: r.created_by,
    createdByName: r.created_by_name ?? undefined,
    dueDate: r.due_date ?? undefined,
    dueTime: r.due_time ?? undefined,
    startDate: r.start_date ?? undefined,
    estimatedMinutes: r.estimated_minutes ?? undefined,
    actualMinutes: r.actual_minutes ?? undefined,
    projectId: r.project_id ?? undefined,
    projectName: r.project_name ?? undefined,
    propertyId: r.property_id ?? undefined,
    propertyName: r.property_name ?? undefined,
    unitId: r.unit_id ?? undefined,
    unitNumber: r.unit_number ?? undefined,
    tenantId: r.tenant_id ?? undefined,
    tenantName: r.tenant_name ?? undefined,
    vendorId: r.vendor_id ?? undefined,
    vendorName: r.vendor_name ?? undefined,
    leaseId: r.lease_id ?? undefined,
    maintenanceRequestId: r.maintenance_request_id ?? undefined,
    expenseId: r.expense_id ?? undefined,
    inspectionId: r.inspection_id ?? undefined,
    requiresApproval: !!r.requires_approval,
    approvalStatus: r.approval_status ?? 'not_required',
    approvedBy: r.approved_by ?? undefined,
    approvedAt: r.approved_at ?? undefined,
    isRecurring: !!r.is_recurring,
    recurrenceRule: r.recurrence_rule ?? undefined,
    recurrenceEndDate: r.recurrence_end_date ?? undefined,
    parentTaskId: r.parent_task_id ?? undefined,
    completedAt: r.completed_at ?? undefined,
    completedBy: r.completed_by ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function serializeProject(r: Row) {
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? undefined,
    status: r.status,
    priority: r.priority,
    ownerId: r.owner_id ?? undefined,
    ownerName: r.owner_name ?? undefined,
    startDate: r.start_date ?? undefined,
    dueDate: r.due_date ?? undefined,
    propertyId: r.property_id ?? undefined,
    propertyName: r.property_name ?? undefined,
    createdBy: r.created_by,
    createdByName: r.created_by_name ?? undefined,
    taskCount: r.task_count ?? 0,
    completedCount: r.completed_count ?? 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function serializeTaskComment(r: Row) {
  return {
    id: r.id,
    taskId: r.task_id,
    userId: r.user_id,
    userName: r.user_name ?? undefined,
    body: r.body,
    createdAt: r.created_at,
  };
}

export function serializeTaskChecklistItem(r: Row) {
  return {
    id: r.id,
    taskId: r.task_id,
    text: r.text,
    done: Number(r.is_done) === 1,
    position: Number(r.position ?? 0),
    createdBy: r.created_by ?? undefined,
    createdAt: r.created_at,
    completedAt: r.completed_at ?? undefined,
    completedBy: r.completed_by ?? undefined,
  };
}

export function serializeTaskActivity(r: Row) {
  return {
    id: r.id,
    taskId: r.task_id,
    action: r.action,
    fromValue: r.from_value ?? undefined,
    toValue: r.to_value ?? undefined,
    userId: r.user_id,
    userName: r.user_name ?? undefined,
    createdAt: r.created_at,
  };
}
