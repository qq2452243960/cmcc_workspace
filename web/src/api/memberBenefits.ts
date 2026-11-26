import { apiRequest } from '../core/http';

export type MemberClaimFlow = 'starbucks' | 'campus' | 'discount' | 'suixin';

export interface MemberOffer {
  id: string;
  name: string;
  price_cents?: number | null;
  can_claim?: boolean;
  claimed?: boolean;
  available?: boolean;
  detail?: string;
}

export interface MemberBenefit {
  key: string;
  name: string;
  kind?: string;
  claimed?: boolean;
  claimed_products?: string[];
  claim_pending?: boolean;
  status_label?: string;
  status_message?: string;
  remaining?: number | null;
  can_claim?: boolean;
  claim_flow?: string;
  claim_hint?: string;
  local_order_notice?: string;
  selection_error?: string;
  url?: string;
  offers?: MemberOffer[];
  selection?: {
    can_check?: boolean;
    url?: string;
    offers: MemberOffer[];
  };
}

export interface MemberCard {
  id: string;
  name: string;
  url?: string;
  benefits: MemberBenefit[];
}

export interface PendingVerificationInfo {
  operation_id: string;
  name: string;
  url?: string;
  sms?: boolean;
  sms_sent?: boolean;
}

export interface MemberProduct {
  key: string;
  name: string;
  claim_status?: string;
  claim_label?: string;
  detail?: string;
  can_claim?: boolean;
  catalogue_kind?: string;
  message?: string;
  verification?: PendingVerificationInfo;
  options?: MemberOffer[];
}

export interface MemberBenefitsStatusResponse {
  members: MemberCard[];
  products: MemberProduct[];
  product_note?: string;
}

export interface MemberPrepareResponse {
  preparation_id?: string;
  operation_id?: string;
  name?: string;
  binding?: string;
  agreement_name?: string;
  agreement?: string;
  purchase_preview?: {
    price_cents: number;
    agreement_name?: string;
    agreement?: string;
  };
}

export interface MemberClaimActionResponse {
  operation_id?: string;
  claimed?: boolean;
  state?: string;
  claimed_products?: string[];
  status_label?: string;
  message: string;
}

export function fetchMemberBenefitsStatus(
  loginId: string,
): Promise<MemberBenefitsStatusResponse> {
  const qs = new URLSearchParams({ login_id: loginId });
  return apiRequest<MemberBenefitsStatusResponse>(`/api/member-benefits/status?${qs}`);
}

export function checkMemberOfferEligibility(params: {
  loginId: string;
  memberId: string;
  benefitKey: string;
  skuId: string;
}): Promise<{ eligibility: { eligible: boolean; message: string }; url?: string }> {
  const qs = new URLSearchParams({
    login_id: params.loginId,
    member_id: params.memberId,
    benefit_key: params.benefitKey,
    sku_id: params.skuId,
  });
  return apiRequest<{ eligibility: { eligible: boolean; message: string }; url?: string }>(
    `/api/member-benefits/offers?${qs}`,
  );
}

export function postMemberBenefitFlow<T = MemberClaimActionResponse>(
  flow: MemberClaimFlow,
  action: 'prepare' | 'sms' | 'claim' | 'resume' | 'verification-sms' | 'verification-claim',
  payload: Record<string, unknown>,
): Promise<T> {
  return apiRequest<T>(`/api/member-benefits/${flow}/${action}`, { body: payload });
}
