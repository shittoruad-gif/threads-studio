import { describe, expect, it, vi, beforeEach } from "vitest";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

// Mock the database module
vi.mock('./db', () => ({
  isFreeGrace: vi.fn(async () => false),
  withFreeGrace: vi.fn(async (_u: number, plan: any) => plan),
  getSubscriptionByUserId: vi.fn(),
  getProjectsByUserId: vi.fn(),
  getProjectById: vi.fn(),
  createProject: vi.fn(),
  countUserProjects: vi.fn(),
  getThreadsAccountsByUserId: vi.fn(),
  getScheduledPostsByUserId: vi.fn(),
  countUserScheduledPosts: vi.fn(),
}));


type AuthenticatedUser = NonNullable<TrpcContext["user"]>;

function createAuthContext(overrides?: Partial<AuthenticatedUser>): TrpcContext {
  const user: AuthenticatedUser = {
    id: 1,
    openId: "test-user-123",
    email: "test@example.com",
    name: "Test User",
    loginMethod: "manus",
    role: "user",
    createdAt: new Date(),
    updatedAt: new Date(),
    lastSignedIn: new Date(),
    stripeCustomerId: null,
    ...overrides,
  };

  return {
    user,
    req: {
      protocol: "https",
      headers: {
        origin: "http://localhost:3000",
      },
    } as TrpcContext["req"],
    res: {
      clearCookie: vi.fn(),
    } as unknown as TrpcContext["res"],
  };
}

function createUnauthContext(): TrpcContext {
  return {
    user: null,
    req: {
      protocol: "https",
      headers: {},
    } as TrpcContext["req"],
    res: {
      clearCookie: vi.fn(),
    } as unknown as TrpcContext["res"],
  };
}

describe("subscription.getStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns free plan status when user has no subscription", async () => {
    const db = await import('./db');
    vi.mocked(db.getSubscriptionByUserId).mockResolvedValue(undefined);

    const ctx = createAuthContext();
    const caller = appRouter.createCaller(ctx);

    const result = await caller.subscription.getStatus();

    expect(result.planId).toBe('free');
    expect(result.status).toBe('active');
    expect(result.isTrialing).toBe(false);
  });

  it("returns subscription status when user has active subscription", async () => {
    const db = await import('./db');
    vi.mocked(db.getSubscriptionByUserId).mockResolvedValue({
      id: 1,
      userId: 1,
      planId: 'pro',
      stripeSubscriptionId: 'sub_123',
      status: 'active',
      trialEndsAt: null,
      currentPeriodEnd: new Date('2025-01-15'),
      cancelAtPeriodEnd: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const ctx = createAuthContext();
    const caller = appRouter.createCaller(ctx);

    const result = await caller.subscription.getStatus();

    expect(result.planId).toBe('pro');
    expect(result.status).toBe('active');
    expect(result.isTrialing).toBe(false);
  });

  it("returns trialing status when user is in trial period", async () => {
    const db = await import('./db');
    const trialEnd = new Date();
    trialEnd.setDate(trialEnd.getDate() + 7);
    
    vi.mocked(db.getSubscriptionByUserId).mockResolvedValue({
      id: 1,
      userId: 1,
      planId: 'light',
      stripeSubscriptionId: 'sub_456',
      status: 'trialing',
      trialEndsAt: trialEnd,
      currentPeriodEnd: trialEnd,
      cancelAtPeriodEnd: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const ctx = createAuthContext();
    const caller = appRouter.createCaller(ctx);

    const result = await caller.subscription.getStatus();

    expect(result.planId).toBe('light');
    expect(result.status).toBe('trialing');
    expect(result.isTrialing).toBe(true);
    expect(result.trialEndsAt).toEqual(trialEnd);
  });
});

describe("subscription.getPlans", () => {
  it("returns all available plans", async () => {
    const ctx = createUnauthContext();
    const caller = appRouter.createCaller(ctx);

    const result = await caller.subscription.getPlans();

    expect(result).toBeInstanceOf(Array);
    expect(result.length).toBeGreaterThan(0);
    
    // Check that plans have required properties
    result.forEach(plan => {
      expect(plan).toHaveProperty('id');
      expect(plan).toHaveProperty('name');
      expect(plan).toHaveProperty('priceMonthly');
      expect(plan).toHaveProperty('features');
    });
  });
});

describe("subscription.createCheckout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("throws error for invalid plan", async () => {
    const ctx = createAuthContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.subscription.createCheckout({ planId: 'invalid-plan' })
    ).rejects.toThrow('Invalid plan');
  });

  it("決済画面のURLに登録メールアドレスを入れて返す（転送先が UnivaPay の決済画面のとき）", async () => {
    const { __clearCheckoutUrlCache } = await import('./checkoutUrl');
    __clearCheckoutUrlCache();
    const fetchMock = vi.fn(async () => new Response(null, {
      status: 301,
      headers: { location: 'https://checkout.gopay.jp/info/00000000-0000-0000-0000-000000000000?secret=dummy' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const ctx = createAuthContext();
      const caller = appRouter.createCaller(ctx);
      const result = await caller.subscription.createCheckout({ planId: 'light' });

      expect(result.emailPrefilled).toBe(true);
      const u = new URL(result.url);
      expect(u.hostname).toBe('checkout.gopay.jp');
      expect(u.searchParams.get('emailAddress')).toBe('test@example.com');
      expect(u.searchParams.get('secret')).toBe('dummy');
    } finally {
      vi.unstubAllGlobals();
      __clearCheckoutUrlCache();
    }
  });

  it("転送先を調べられないときは、今までどおりの決済リンクを返す（決済を止めない）", async () => {
    const { getPlan } = await import('../shared/plans');
    const { __clearCheckoutUrlCache } = await import('./checkoutUrl');
    __clearCheckoutUrlCache();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    try {
      const ctx = createAuthContext();
      const caller = appRouter.createCaller(ctx);
      const result = await caller.subscription.createCheckout({ planId: 'light' });

      expect(result.url).toBe(getPlan('light')!.univapayLinkUrl);
      expect(result.emailPrefilled).toBe(false);
    } finally {
      vi.unstubAllGlobals();
      __clearCheckoutUrlCache();
    }
  });
});

describe("project.create", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("allows project creation within limit", async () => {
    const db = await import('./db');
    vi.mocked(db.getSubscriptionByUserId).mockResolvedValue(undefined); // No subscription (free, maxProjects=1)
    vi.mocked(db.countUserProjects).mockResolvedValue(0); // 0 of 1 projects used（上限内）
    vi.mocked(db.createProject).mockResolvedValue();

    const ctx = createAuthContext();
    const caller = appRouter.createCaller(ctx);

    const result = await caller.project.create({
      id: 'proj_123',
      title: 'Test Project',
    });

    expect(result.success).toBe(true);
    expect(db.createProject).toHaveBeenCalled();
  });

  it("blocks project creation when limit reached for light plan", async () => {
    const db = await import('./db');
    vi.mocked(db.getSubscriptionByUserId).mockResolvedValue({
      id: 1,
      userId: 1,
      planId: 'light',
      stripeSubscriptionId: 'sub_123',
      status: 'active',
      trialEndsAt: null,
      currentPeriodEnd: new Date('2025-12-31'),
      cancelAtPeriodEnd: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    vi.mocked(db.countUserProjects).mockResolvedValue(3); // 3 of 3 projects used (at limit for light plan)

    const ctx = createAuthContext();
    const caller = appRouter.createCaller(ctx);

    await expect(
      caller.project.create({
        id: 'proj_456',
        title: 'Another Project',
      })
    ).rejects.toThrow(/上限/);
  });
});
