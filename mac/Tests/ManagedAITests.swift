import XCTest
@testable import Pica

final class ManagedAITests: XCTestCase {
    func testReleaseEndpointRejectsPlaintextAndURLsThatCanLeakCredentials() {
        for value in ["", "$(PICA_SERVICE_URL)", "http://api.pica.example", "https://user:password@api.pica.example",
                      "https://api.pica.example?token=secret", "https://api.pica.example#fragment", "https://api.pica.example/other"] {
            XCTAssertNil(ManagedAIConfiguration.validatedURL(value), value)
        }
        XCTAssertEqual(ManagedAIConfiguration.validatedURL("https://api.pica.example")?.host, "api.pica.example")
    }

    func testDevelopmentExceptionIsLimitedToLoopback() {
        XCTAssertNotNil(ManagedAIConfiguration.validatedURL("http://127.0.0.1:8787", allowLoopback: true))
        XCTAssertNil(ManagedAIConfiguration.validatedURL("http://api.pica.example", allowLoopback: true))
        XCTAssertNil(ManagedAIConfiguration.validatedURL("http://127.0.0.1:8787"))
    }

    func testPartialStreamIsNeverAcceptedAsACompleteAnswer() throws {
        var stream = ManagedAIStream()
        XCTAssertEqual(try stream.consume(#"{"type":"delta","text":"Partial scene"}"#), "Partial scene")
        XCTAssertThrowsError(try stream.finish())
        XCTAssertThrowsError(try stream.consume(#"{"type":"error","code":"usage_limit","message":"Allowance reached."}"#))
        XCTAssertThrowsError(try stream.finish())
    }

    func testStreamRequiresTerminalCompletionAndPreservesUnicode() throws {
        var stream = ManagedAIStream()
        _ = try stream.consume(#"{"type":"delta","text":"INT. CAFÉ — "}"#)
        _ = try stream.consume(#"{"type":"delta","text":"NIGHT"}"#)
        _ = try stream.consume(#"{"type":"done","model":"gemini-test"}"#)
        XCTAssertEqual(try stream.finish(), "INT. CAFÉ — NIGHT")
        XCTAssertThrowsError(try stream.consume(#"{"type":"delta","text":"late"}"#))
    }

    func testMalformedAndEmptyResponsesFailClosed() throws {
        var stream = ManagedAIStream()
        XCTAssertThrowsError(try stream.consume("not json"))
        XCTAssertThrowsError(try stream.consume(#"{"type":"delta"}"#))
        XCTAssertThrowsError(try stream.consume(#"{"type":"unexpected"}"#))
        _ = try stream.consume(#"{"type":"done"}"#)
        XCTAssertThrowsError(try stream.finish())
    }

    func testAccountContractDecodesWithoutGivingInactiveSubscriptionsAccess() throws {
        let data = Data(#"{"email":"writer@example.com","subscription":{"status":"past_due","canUseAI":false,"periodEnd":null},"usage":{"used":500,"limit":1000,"remaining":500,"unit":"credits"},"model":"gemini-test"}"#.utf8)
        let account = try JSONDecoder().decode(ManagedAIAccount.self, from: data)
        XCTAssertFalse(account.subscription.canUseAI)
        XCTAssertEqual(account.usage.remaining, 500)
        XCTAssertEqual(account.usage.totalRemaining, 500)
        XCTAssertEqual(account.usage.purchasedRemaining, 0)
        XCTAssertEqual(account.subscription.plan, "none")
        XCTAssertTrue(account.subscription.isPaid, "Legacy paid states must still open the billing portal")
        XCTAssertFalse(account.trial.active)
        XCTAssertNil(account.offers)
    }

    func testExpandedAccountContractDecodesTrialBalancesAndConfiguredOffers() throws {
        let data = Data(#"{"email":"writer@example.com","subscription":{"status":"active","canUseAI":true,"periodEnd":null,"plan":"trial","isPaid":false},"trial":{"startedAt":"2026-10-04T00:00:00Z","endsAt":"2026-11-03T00:00:00Z","active":true},"usage":{"used":300,"limit":1000,"remaining":700,"unit":"credits","resetsAt":"2026-11-03T00:00:00Z","purchasedRemaining":1500,"totalRemaining":2200,"periodStart":"2026-10-04T00:00:00Z"},"offers":{"plans":[{"id":"plus","name":"Pica Plus","priceUSD":10,"credits":4000,"periodDays":30},{"id":"pro","name":"Pica Pro","priceUSD":20,"credits":10000,"periodDays":30}],"creditPacks":[{"id":"credits-1500","priceUSD":5,"credits":1500}],"trial":{"days":30,"credits":1000}},"model":"gemini-test"}"#.utf8)
        let account = try JSONDecoder().decode(ManagedAIAccount.self, from: data)
        XCTAssertEqual(account.subscription.plan, "trial")
        XCTAssertFalse(account.subscription.isPaid)
        XCTAssertTrue(account.trial.active)
        XCTAssertEqual(account.usage.purchasedRemaining, 1500)
        XCTAssertEqual(account.usage.totalRemaining, 2200)
        XCTAssertEqual(account.offers?.plans.map(\.id), ["plus", "pro"])
        XCTAssertEqual(account.offers?.creditPacks.first?.id, "credits-1500")
        XCTAssertEqual(account.offers?.trial?.days, 30)
        XCTAssertEqual(account.offers?.trial?.credits, 1000)
    }
}

/// The fixture intercepts every request in its own ephemeral URLSession. No real networking,
/// Keychain access, defaults writes, or shared production client are used by these tests.
final class ManagedAISessionTests: XCTestCase {
    func testConcurrentRequestsShareOneRefreshAndPersistRotatedCredentials() async throws {
        let fixture = SessionFixture(expired: true)
        defer { fixture.close() }
        let gate = fixture.hold("/v1/auth/refresh")
        let started = expectation(description: "all callers started")
        started.expectedFulfillmentCount = 12
        let requests = (0..<12).map { _ in Task {
            started.fulfill()
            return try await fixture.client.account()
        } }
        await fulfillment(of: [gate.arrived, started], timeout: 3)
        gate.release()
        for request in requests { _ = try await request.value }
        XCTAssertEqual(fixture.count("/v1/auth/refresh"), 1)
        XCTAssertEqual(fixture.store.session?.refreshToken, "refresh-rotated")
        XCTAssertEqual(fixture.count("/v1/account"), 12)
        XCTAssertTrue(fixture.requests("/v1/account").allSatisfy { $0.value(forHTTPHeaderField: "Authorization") == "Bearer access-rotated" })
    }

    func testCancelingRefreshStarterDoesNotDiscardRotationForOtherCallers() async throws {
        let fixture = SessionFixture(expired: true)
        defer { fixture.close() }
        let gate = fixture.hold("/v1/auth/refresh")
        let starter = Task { try await fixture.client.account() }
        await fulfillment(of: [gate.arrived], timeout: 3)
        let survivor = Task { try await fixture.client.account() }
        starter.cancel()
        gate.release()
        await assertCanceled(starter)
        _ = try await survivor.value
        _ = try await fixture.client.account()
        XCTAssertEqual(fixture.count("/v1/auth/refresh"), 1)
        XCTAssertEqual(fixture.store.session?.refreshToken, "refresh-rotated")
        XCTAssertTrue(fixture.store.signedIn)
    }

    func testLogoutWhileRefreshingNeverUploadsOrResurrectsSession() async throws {
        let fixture = SessionFixture(expired: true)
        defer { fixture.close() }
        let gate = fixture.hold("/v1/auth/refresh")
        let first = Task { try await fixture.client.account() }
        await fulfillment(of: [gate.arrived], timeout: 3)
        let response = Task { try await fixture.answer() }
        await fixture.client.signOut()
        gate.release()
        await assertFails(first)
        await assertFails(response)
        XCTAssertEqual(fixture.count("/v1/ai/respond"), 0)
        XCTAssertNil(fixture.store.session)
        XCTAssertNil(fixture.store.account)
        XCTAssertFalse(fixture.store.signedIn)
        do { _ = try await fixture.client.account(); XCTFail("Logged-out client accepted an account request") } catch {}
        XCTAssertEqual(fixture.count("/v1/account"), 0)
    }

    func testAccountReplacementDuringRefreshCannotUploadWithOldSession() async throws {
        let fixture = SessionFixture(expired: true)
        defer { fixture.close() }
        let gate = fixture.hold("/v1/auth/refresh")
        let oldRequest = Task { try await fixture.answer() }
        await fulfillment(of: [gate.arrived], timeout: 3)
        try await fixture.client.verifyCode(email: "second@example.com", code: "123456")
        gate.release()
        await assertFails(oldRequest)
        let account = try await fixture.client.account()
        XCTAssertEqual(account.email, "second@example.com")
        XCTAssertEqual(fixture.store.session?.refreshToken, "refresh-second")
        XCTAssertEqual(fixture.count("/v1/ai/respond"), 0)
    }

    func testPendingAccountReplacementCannotUsePreviousAccount() async throws {
        let fixture = SessionFixture(expired: false)
        defer { fixture.close() }
        let gate = fixture.hold("/v1/auth/verify")
        let login = Task { try await fixture.client.verifyCode(email: "second@example.com", code: "123456") }
        await fulfillment(of: [gate.arrived], timeout: 3)
        do { _ = try await fixture.answer(); XCTFail("Uploaded with previous account during sign-in") } catch {}
        XCTAssertEqual(fixture.count("/v1/ai/respond"), 0)
        XCTAssertFalse(fixture.store.signedIn)
        gate.release()
        try await login.value
        let account = try await fixture.client.account()
        XCTAssertEqual(account.email, "second@example.com")
    }

    func testLogoutDuringPostStreamAccountRefreshRejectsCompletedAnswer() async throws {
        let fixture = SessionFixture(expired: false)
        defer { fixture.close() }
        let gate = fixture.hold("/v1/account")
        let response = Task { try await fixture.answer() }
        await fulfillment(of: [gate.arrived], timeout: 3)
        // Reaching /account proves that the stream's terminal done was already consumed.
        await fixture.client.signOut()
        gate.release()
        await assertCanceled(response)
        XCTAssertEqual(fixture.count("/v1/ai/respond"), 1)
        XCTAssertNil(fixture.store.account)
        XCTAssertNil(fixture.store.session)
        XCTAssertFalse(fixture.store.signedIn)
    }

    func testLateVerificationCannotSignBackInAfterLogout() async throws {
        let fixture = SessionFixture(expired: false)
        defer { fixture.close() }
        let gate = fixture.hold("/v1/auth/verify")
        let login = Task { try await fixture.client.verifyCode(email: "second@example.com", code: "123456") }
        await fulfillment(of: [gate.arrived], timeout: 3)
        await fixture.client.signOut()
        gate.release()
        await assertCanceled(login)
        XCTAssertNil(fixture.store.session)
        XCTAssertFalse(fixture.store.signedIn)
    }

    func testLogoutRemainsEffectiveAfterRelaunchWhenCredentialDeletionFails() async throws {
        let fixture = SessionFixture(expired: false)
        defer { fixture.close() }
        fixture.store.simulateFailures(save: false, delete: true)
        await fixture.client.signOut()
        XCTAssertNotNil(fixture.store.session, "Fixture must retain old credentials to exercise the failure")
        XCTAssertFalse(fixture.store.signedIn)
        let reloaded = fixture.reloadedClient()
        do { _ = try await reloaded.account(); XCTFail("Reloaded a signed-out credential") } catch {}
        XCTAssertEqual(fixture.count("/v1/account"), 0)
    }

    func testFailedAccountReplacementClearsPreviousAccountAndDisablesOldCredentials() async throws {
        let fixture = SessionFixture(expired: false)
        defer { fixture.close() }
        _ = try await fixture.client.account()
        fixture.store.simulateFailures(save: true, delete: true)
        do {
            try await fixture.client.verifyCode(email: "second@example.com", code: "123456")
            XCTFail("Failed secure storage was accepted")
        } catch {}
        XCTAssertFalse(fixture.store.signedIn)
        XCTAssertNil(fixture.store.account)
        do { _ = try await fixture.client.account(); XCTFail("Old session remained usable") } catch {}
        let reloaded = fixture.reloadedClient()
        do { _ = try await reloaded.account(); XCTFail("Old credentials survived as signed in") } catch {}
        XCTAssertEqual(fixture.count("/v1/account"), 1)
    }

    func testRevokedRefreshClearsSessionAndCacheEvenWhenStartupSuppressesError() async throws {
        let fixture = SessionFixture(expired: true)
        defer { fixture.close() }
        fixture.store.saveAccount(try JSONDecoder().decode(ManagedAIAccount.self, from: Data(#"{"email":"first@example.com","subscription":{"status":"active","canUseAI":true},"usage":{"used":1,"limit":100,"remaining":99,"unit":"credits"},"model":"test"}"#.utf8)))
        fixture.fail("/v1/auth/refresh", status: 401, code: "unauthorized")
        await fixture.client.refreshIfSignedIn()
        XCTAssertFalse(fixture.store.signedIn)
        XCTAssertNil(fixture.store.account)
        XCTAssertNil(fixture.store.session)
        do { _ = try await fixture.client.account(); XCTFail("Revoked credentials remained usable") } catch {}
        XCTAssertEqual(fixture.count("/v1/auth/refresh"), 1)
        XCTAssertEqual(fixture.count("/v1/account"), 0)
    }

    func testTemporaryAndUnrecognizedRefreshFailuresPreserveCredentialsForRetry() async throws {
        for (status, code) in [(503, "authentication_unavailable"), (429, "authentication_rate_limited"),
                               (401, "provider_error"), (401, ""), (403, "account_unavailable")] {
            let fixture = SessionFixture(expired: true)
            defer { fixture.close() }
            fixture.fail("/v1/auth/refresh", status: status, code: code)
            await fixture.client.refreshIfSignedIn()
            XCTAssertTrue(fixture.store.signedIn, "\(status)/\(code)")
            XCTAssertEqual(fixture.store.session?.refreshToken, "refresh-original")
            fixture.succeed("/v1/auth/refresh")
            _ = try await fixture.client.account()
            XCTAssertEqual(fixture.store.session?.refreshToken, "refresh-rotated")
        }
    }

    func testTransportFailurePreservesSessionAndCachedAccount() async throws {
        let fixture = SessionFixture(expired: false)
        defer { fixture.close() }
        _ = try await fixture.client.account()
        fixture.failTransport("/v1/account")
        await fixture.client.refreshIfSignedIn()
        XCTAssertTrue(fixture.store.signedIn)
        XCTAssertEqual(fixture.store.account?.email, "first@example.com")
        XCTAssertEqual(fixture.store.session?.refreshToken, "refresh-original")
        fixture.succeed("/v1/account")
        _ = try await fixture.client.account()
    }

    func testProtectedRoutesClearDefinitivelyRejectedSession() async throws {
        for path in ["/v1/account", "/v1/billing/checkout", "/v1/ai/respond"] {
            let fixture = SessionFixture(expired: false)
            defer { fixture.close() }
            fixture.fail(path, status: 401, code: "unauthorized")
            do {
                switch path {
                case "/v1/account": _ = try await fixture.client.account()
                case "/v1/billing/checkout": _ = try await fixture.client.billingURL(portal: false)
                default: _ = try await fixture.answer()
                }
                XCTFail("Rejected session was accepted")
            } catch {}
            XCTAssertFalse(fixture.store.signedIn, path)
            XCTAssertNil(fixture.store.session, path)
        }
    }

    func testExistingStripeSubscriptionFallsBackFromCheckoutToPortal() async throws {
        for code in ["subscription_exists", "subscription_active"] {
            let fixture = SessionFixture(expired: false)
            defer { fixture.close() }
            fixture.fail("/v1/billing/checkout", status: 409, code: code)

            let url = try await fixture.client.billingURL(portal: false)

            XCTAssertEqual(url.absoluteString, "https://billing.stripe.com/session", code)
            XCTAssertEqual(fixture.count("/v1/billing/checkout"), 1, code)
            XCTAssertEqual(fixture.count("/v1/billing/portal"), 1, code)
        }
    }

    func testSelectedPlanAndCreditPackUseTheirDedicatedCheckoutPayloads() async throws {
        let fixture = SessionFixture(expired: false)
        defer { fixture.close() }

        _ = try await fixture.client.subscriptionCheckoutURL(plan: "pro")
        _ = try await fixture.client.creditCheckoutURL(pack: "credits-1500")

        XCTAssertEqual(fixture.jsonBody("/v1/billing/checkout")["plan"] as? String, "pro")
        XCTAssertEqual(fixture.jsonBody("/v1/billing/credits/checkout")["pack"] as? String, "credits-1500")
        XCTAssertEqual(fixture.count("/v1/billing/portal"), 0)
    }

    func testPlanConflictRetriesOnlyThroughPortalAndCreditConflictDoesNot() async throws {
        let plan = SessionFixture(expired: false)
        defer { plan.close() }
        plan.fail("/v1/billing/checkout", status: 409, code: "subscription_exists")

        _ = try await plan.client.subscriptionCheckoutURL(plan: "plus")

        XCTAssertEqual(plan.jsonBody("/v1/billing/checkout")["plan"] as? String, "plus")
        XCTAssertEqual(plan.count("/v1/billing/portal"), 1)

        let credits = SessionFixture(expired: false)
        defer { credits.close() }
        credits.fail("/v1/billing/credits/checkout", status: 409, code: "subscription_exists")
        do {
            _ = try await credits.client.creditCheckoutURL(pack: "credits-1500")
            XCTFail("Credit checkout conflict incorrectly succeeded")
        } catch {}
        XCTAssertEqual(credits.count("/v1/billing/portal"), 0)
    }

    func testCheckoutErrorsOtherThanSubscriptionExistsDoNotOpenPortal() async throws {
        for (status, code) in [(409, "billing_disabled"), (503, "billing_unavailable"), (409, "")] {
            let fixture = SessionFixture(expired: false)
            defer { fixture.close() }
            fixture.fail("/v1/billing/checkout", status: status, code: code)

            do {
                _ = try await fixture.client.billingURL(portal: false)
                XCTFail("Accepted checkout failure \(status)/\(code)")
            } catch {}

            XCTAssertEqual(fixture.count("/v1/billing/checkout"), 1)
            XCTAssertEqual(fixture.count("/v1/billing/portal"), 0)
        }
    }

    func testLogoutDuringCheckoutConflictPreventsPortalFallback() async throws {
        let fixture = SessionFixture(expired: false)
        defer { fixture.close() }
        fixture.fail("/v1/billing/checkout", status: 409, code: "subscription_exists")
        let gate = fixture.hold("/v1/billing/checkout")
        let checkout = Task { try await fixture.client.billingURL(portal: false) }
        await fulfillment(of: [gate.arrived], timeout: 3)

        await fixture.client.signOut()
        gate.release()

        await assertCanceled(checkout)
        XCTAssertEqual(fixture.count("/v1/billing/portal"), 0)
    }

    func testBillingLinksRequireApprovedStripeHTTPSHostsWithoutCredentials() async throws {
        for value in [
            "http://checkout.stripe.com/session",
            "https://checkout.stripe.com.evil.example/session",
            "https://user:password@billing.stripe.com/session",
            "https://stripe.com/session",
        ] {
            let fixture = SessionFixture(expired: false)
            defer { fixture.close() }
            fixture.setBillingURL(value, for: "/v1/billing/checkout")

            do {
                _ = try await fixture.client.billingURL(portal: false)
                XCTFail("Accepted unsafe billing URL: \(value)")
            } catch {}
        }

        let fixture = SessionFixture(expired: false)
        defer { fixture.close() }
        let checkout = try await fixture.client.billingURL(portal: false)
        let portal = try await fixture.client.billingURL(portal: true)
        XCTAssertEqual(checkout.host, "checkout.stripe.com")
        XCTAssertEqual(portal.host, "billing.stripe.com")
    }

    func testLateRejectionCannotClearReplacementAccount() async throws {
        let fixture = SessionFixture(expired: false)
        defer { fixture.close() }
        fixture.fail("/v1/account", status: 401, code: "unauthorized")
        let gate = fixture.hold("/v1/account")
        let old = Task { try await fixture.client.account() }
        await fulfillment(of: [gate.arrived], timeout: 3)
        try await fixture.client.verifyCode(email: "second@example.com", code: "123456")
        fixture.succeed("/v1/account")
        gate.release()
        await assertFails(old)
        _ = try await fixture.client.account()
        XCTAssertTrue(fixture.store.signedIn)
        XCTAssertEqual(fixture.store.session?.refreshToken, "refresh-second")
        XCTAssertEqual(fixture.store.account?.email, "second@example.com")
    }

    func testLateRejectionCannotClearRotatedSession() async throws {
        // Start with an access token just outside the client's 60-second refresh window.
        let fixture = SessionFixture(expired: false, lifetime: 62)
        defer { fixture.close() }
        fixture.fail("/v1/account", status: 401, code: "unauthorized")
        let gate = fixture.hold("/v1/account")
        let old = Task { try await fixture.client.account() }
        await fulfillment(of: [gate.arrived], timeout: 3)
        XCTAssertEqual(fixture.count("/v1/auth/refresh"), 0)
        try await Task.sleep(for: .seconds(2.1))
        fixture.succeed("/v1/account")
        fixture.unhold("/v1/account")
        _ = try await fixture.client.account()
        XCTAssertEqual(fixture.store.session?.refreshToken, "refresh-rotated")
        gate.release()
        await assertFails(old)
        XCTAssertTrue(fixture.store.signedIn)
        XCTAssertEqual(fixture.store.session?.refreshToken, "refresh-rotated")
        XCTAssertEqual(fixture.store.account?.email, "first@example.com")
    }

    private func assertCanceled<T>(_ task: Task<T, Error>, file: StaticString = #filePath, line: UInt = #line) async {
        do { _ = try await task.value; XCTFail("Expected cancellation", file: file, line: line) }
        catch { XCTAssertTrue(error is CancellationError, "Unexpected error: \(error)", file: file, line: line) }
    }

    private func assertFails<T>(_ task: Task<T, Error>, file: StaticString = #filePath, line: UInt = #line) async {
        do { _ = try await task.value; XCTFail("Expected request rejection", file: file, line: line) } catch {}
    }
}

private final class MemorySessionStorage: ManagedAIStorage, @unchecked Sendable {
    private let lock = NSLock()
    private var encoded: String?
    private var connected = false
    private var cachedAccount: ManagedAIAccount?
    private var failSave = false
    private var failDelete = false
    func simulateFailures(save: Bool, delete: Bool) { lock.withLock { failSave = save; failDelete = delete } }
    init(_ session: ManagedAISession) {
        encoded = String(data: try! JSONEncoder().encode(session), encoding: .utf8)
        connected = true
    }
    var session: ManagedAISession? {
        guard let encoded = loadSession() else { return nil }
        return try? JSONDecoder().decode(ManagedAISession.self, from: Data(encoded.utf8))
    }
    var account: ManagedAIAccount? { lock.withLock { cachedAccount } }
    func loadSession() -> String? { lock.withLock { encoded } }
    func saveSession(_ value: String) -> Bool { lock.withLock { guard !failSave else { return false }; encoded = value; return true } }
    func deleteSession() { lock.withLock { if !failDelete { encoded = nil } } }
    var signedIn: Bool { lock.withLock { connected } }
    func setSignedIn() { lock.withLock { connected = true } }
    func saveAccount(_ account: ManagedAIAccount) { lock.withLock { cachedAccount = account } }
    func clearAccount() { lock.withLock { cachedAccount = nil } }
    func clearState() { lock.withLock { cachedAccount = nil; connected = false } }
}

private final class RequestGate: @unchecked Sendable {
    let arrived: XCTestExpectation
    private let lock = NSLock()
    private var pending: [() -> Void] = []
    private var released = false
    init(_ path: String) { arrived = XCTestExpectation(description: "request reached \(path)") }
    func accept(_ reply: @escaping () -> Void) {
        let immediate = lock.withLock {
            if released { return true }
            pending.append(reply)
            return false
        }
        arrived.fulfill()
        if immediate { reply() }
    }
    func release() {
        let replies = lock.withLock { released = true; let values = pending; pending = []; return values }
        replies.forEach { $0() }
    }
}

private final class SessionFixture: @unchecked Sendable {
    let store: MemorySessionStorage
    let client: ManagedAIClient
    private let network: URLSession
    private let host: String
    private let lock = NSLock()
    private var recorded: [URLRequest] = []
    private var recordedBodies: [String: [[String: Any]]] = [:]
    private var gates: [String: RequestGate] = [:]
    private enum Failure {
        case service(Int, String)
        case transport
    }
    private var failures: [String: Failure] = [:]
    private var billingURLs = [
        "/v1/billing/checkout": "https://checkout.stripe.com/session",
        "/v1/billing/credits/checkout": "https://checkout.stripe.com/credits-session",
        "/v1/billing/portal": "https://billing.stripe.com/session",
    ]

    init(expired: Bool, lifetime: Double = 3600) {
        host = "test-\(UUID().uuidString.lowercased()).invalid"
        let base = URL(string: "https://\(host)")!
        store = MemorySessionStorage(ManagedAISession(accessToken: "access-original", refreshToken: "refresh-original", expiresAt: Date().timeIntervalSince1970 + (expired ? -1 : lifetime), email: "first@example.com"))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SessionURLProtocol.self]
        network = URLSession(configuration: configuration)
        client = ManagedAIClient(network: network, storage: store, serviceURL: { base })
        SessionURLProtocol.register(host: host) { [weak self] request in self?.receive(request) }
    }
    func reloadedClient() -> ManagedAIClient {
        let base = URL(string: "https://\(host)")!
        return ManagedAIClient(network: network, storage: store, serviceURL: { base })
    }
    func close() {
        network.invalidateAndCancel()
        lock.withLock { Array(gates.values) }.forEach { $0.release() }
        SessionURLProtocol.unregister(host: host)
    }
    func hold(_ path: String) -> RequestGate {
        let gate = RequestGate(path)
        lock.withLock { gates[path] = gate }
        return gate
    }
    func fail(_ path: String, status: Int, code: String) { lock.withLock { failures[path] = .service(status, code) } }
    func failTransport(_ path: String) { lock.withLock { failures[path] = .transport } }
    func setBillingURL(_ url: String, for path: String) { lock.withLock { billingURLs[path] = url } }
    func succeed(_ path: String) { _ = lock.withLock { failures.removeValue(forKey: path) } }
    func unhold(_ path: String) { _ = lock.withLock { gates.removeValue(forKey: path) } }
    func requests(_ path: String) -> [URLRequest] { lock.withLock { recorded.filter { $0.url?.path == path } } }
    func count(_ path: String) -> Int { requests(path).count }
    func jsonBody(_ path: String) -> [String: Any] {
        lock.withLock { recordedBodies[path]?.last ?? [:] }
    }
    func answer() async throws -> String {
        try await client.respond(instructions: "Test only", turns: [ChatTurn(role: "user", text: "Synthetic screenplay")], json: false, onChunk: nil)
    }
    private func receive(_ operation: SessionURLProtocol) {
        let request = operation.request
        let path = request.url!.path
        let body = Self.jsonBody(request)
        let (gate, failure) = lock.withLock {
            recorded.append(request)
            if let body { recordedBodies[path, default: []].append(body) }
            return (gates[path], failures[path])
        }
        let reply = { () -> Void in
            if let failure {
                switch failure {
                case .service(let status, let code):
                    let data = try! JSONSerialization.data(withJSONObject: ["error": ["code": code, "message": "Synthetic service failure"]])
                    operation.complete(data, contentType: "application/json", status: status)
                case .transport: operation.fail(URLError(.notConnectedToInternet))
                }
                return
            }
            var contentType = "application/json"
            let data: Data
            switch path {
            case "/v1/auth/refresh", "/v1/auth/verify":
                let second = path == "/v1/auth/verify"
                data = try! JSONEncoder().encode(ManagedAISession(accessToken: second ? "access-second" : "access-rotated", refreshToken: second ? "refresh-second" : "refresh-rotated", expiresAt: Date().timeIntervalSince1970 + 3600, email: second ? "second@example.com" : "first@example.com"))
            case "/v1/account":
                let email = request.value(forHTTPHeaderField: "Authorization") == "Bearer access-second" ? "second@example.com" : "first@example.com"
                data = Data("{\"email\":\"\(email)\",\"subscription\":{\"status\":\"active\",\"canUseAI\":true},\"usage\":{\"used\":1,\"limit\":100,\"remaining\":99,\"unit\":\"credits\"},\"model\":\"test\"}".utf8)
            case "/v1/ai/respond":
                contentType = "text/event-stream"
                data = Data("data: {\"type\":\"delta\",\"text\":\"Completed answer\"}\n\ndata: {\"type\":\"done\"}\n\n".utf8)
            case "/v1/billing/checkout", "/v1/billing/credits/checkout", "/v1/billing/portal":
                let url = self.lock.withLock { self.billingURLs[path]! }
                data = try! JSONSerialization.data(withJSONObject: ["url": url])
            case "/v1/auth/logout": data = Data("{}".utf8)
            default:
                XCTFail("Unexpected request: \(path)")
                operation.complete(Data(), contentType: "application/json", status: 500)
                return
            }
            operation.complete(data, contentType: contentType)
        }
        if let gate { gate.accept(reply) } else { reply() }
    }

    private static func jsonBody(_ request: URLRequest) -> [String: Any]? {
        var data = request.httpBody ?? Data()
        if data.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while true {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(contentsOf: buffer.prefix(count))
            }
        }
        guard !data.isEmpty else { return [:] }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }
}

private final class SessionURLProtocol: URLProtocol, @unchecked Sendable {
    private static let registryLock = NSLock()
    private static var handlers: [String: (SessionURLProtocol) -> Void] = [:]
    private let stateLock = NSLock()
    private var stopped = false
    static func register(host: String, handler: @escaping (SessionURLProtocol) -> Void) { registryLock.withLock { handlers[host] = handler } }
    static func unregister(host: String) { _ = registryLock.withLock { handlers.removeValue(forKey: host) } }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let handler = Self.registryLock.withLock({ Self.handlers[request.url?.host ?? ""] }) else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        handler(self)
    }
    override func stopLoading() { stateLock.withLock { stopped = true } }
    func fail(_ error: Error) {
        stateLock.withLock {
            guard !stopped else { return }
            client?.urlProtocol(self, didFailWithError: error)
        }
    }
    func complete(_ data: Data, contentType: String, status: Int = 200) {
        stateLock.withLock {
            guard !stopped else { return }
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": contentType])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        }
    }
}
