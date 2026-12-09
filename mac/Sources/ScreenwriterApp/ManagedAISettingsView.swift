import SwiftUI

/// Pica account, plan, and prepaid-credit controls. Provider credentials never enter the editor.
struct ManagedAISettingsView: View {
    @Environment(\.openURL) private var openURL
    @State private var email = ""
    @State private var code = ""
    @State private var codeSent = false
    @State private var consentAccepted = false
    @State private var signedIn = ManagedAIState.signedIn
    @State private var account = ManagedAIState.account
    @State private var offers = ManagedAIOffers.empty
    @State private var busy = false
    @State private var status = ""

    var body: some View {
        Section {
            if ManagedAIConfiguration.serviceURL == nil {
                Text("Pica plans are not available in this build yet. You can use your own Gemini key instead.")
            } else {
                accountControls
                offerControls
            }
            if busy { ProgressView().controlSize(.small) }
            if !status.isEmpty {
                Text(status).font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
            }
        } header: {
            Text("Pica smart features")
        } footer: {
            Text("Pica is a free local editor. Writing, saving, exporting, and on-device features keep working without a plan. When you approve a cloud smart feature, the selected text and needed story context are sent to \(CloudModel.managedProviderName) through Pica and use credits.")
        }
        .disabled(busy)
        .task { await load() }
        .onReceive(NotificationCenter.default.publisher(for: CloudModel.settingsChanged)) { _ in
            signedIn = ManagedAIState.signedIn
            account = ManagedAIState.account
        }
    }

    @ViewBuilder private var accountControls: some View {
        if signedIn {
            if let account {
                LabeledContent("Account", value: account.email)
                LabeledContent("Plan", value: planLabel(account))
                if account.usage.limit > 0 {
                    ProgressView(
                        value: Double(min(account.usage.used, account.usage.limit)),
                        total: Double(account.usage.limit)
                    )
                    LabeledContent("Included credits", value: "\(account.usage.remaining.formatted()) of \(account.usage.limit.formatted())")
                }
                if !isBetaAccess(account) || account.usage.purchasedRemaining > 0 {
                    LabeledContent("Purchased credits", value: account.usage.purchasedRemaining.formatted())
                }
                LabeledContent("Total available", value: "\(account.usage.totalRemaining.formatted()) credits")
                Text("Credits reflect the amount of text processed and generated. Longer scripts and conversations use more. Interrupted requests may still use credits.")
                    .font(.caption).foregroundStyle(.secondary)
                periodDetails(account)
            } else {
                Text("Signed in to Pica. Refresh to check your plan and credits.")
            }
            HStack {
                Button("Refresh") { perform { account = try await ManagedAIClient.shared.account() } }
                if account.map({ hasManageableSubscription($0) }) == true {
                    Button("Manage subscription…") { openPortal() }
                }
                Spacer()
                Button("Sign out") {
                    perform {
                        let previousEmail = account?.email ?? ""
                        await ManagedAIClient.shared.signOut()
                        if !previousEmail.isEmpty {
                            CloudModel.clearAccountConsent(provider: "pica", email: previousEmail)
                        }
                        account = nil; signedIn = false; code = ""; codeSent = false; consentAccepted = false
                        status = "Signed out. Signing out does not cancel a paid subscription."
                    }
                }
            }
        } else {
            if let trial = offers.trial {
                if offers.plans.isEmpty && trial.credits >= 10_000 {
                    Text("Invited beta testers receive \(trial.credits.formatted()) free Pica Pro credits (\(trial.days) days) after email verification. No payment card or subscription is required.")
                        .font(.callout)
                } else {
                    Text("New accounts receive \(trial.days) free days with \(trial.credits.formatted()) credits after email verification. No card is required, and the trial never charges automatically.")
                        .font(.callout)
                }
            }
            TextField("Email address", text: $email)
                .textContentType(.emailAddress)
                .onChange(of: email) { _, _ in codeSent = false; code = "" }
            if codeSent {
                TextField("Email code", text: $code)
                    .textContentType(.oneTimeCode)
                Text("Enter the code sent to your email. Check your spam folder if it has not arrived.")
                    .font(.callout).foregroundStyle(.secondary)
                Toggle(isOn: $consentAccepted) {
                    Text("I understand that when I use cloud smart features (Writers' Room and continuity reports), the script and story context they need are sent to \(CloudModel.managedProviderName) through Pica and use Pica credits. Local editing and on-device features never leave this Mac.")
                        .font(.callout)
                }
            }
            HStack {
                Button(codeSent ? "Send another code" : "Email me a code") {
                    perform {
                        try await ManagedAIClient.shared.sendCode(email: email)
                        codeSent = true
                        status = "If this address can receive Pica emails, a sign-in code is on its way."
                    }
                }
                .disabled(!email.contains("@"))
                if codeSent {
                    Button("Sign in") {
                        perform {
                            try await ManagedAIClient.shared.verifyCode(email: email, code: code)
                            signedIn = true; code = ""
                            let loaded = try await ManagedAIClient.shared.account()
                            account = loaded
                            CloudModel.recordAccountConsent(provider: "pica", email: loaded.email)
                        }
                    }
                    .disabled(code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !consentAccepted)
                }
            }
        }
    }

    @ViewBuilder private var offerControls: some View {
        let configured = account?.offers ?? offers
        if !configured.plans.isEmpty {
            Divider()
            Text("Pica Plus and Pica Pro include the same smart features; Pro includes more credits.")
                .font(.callout)
            if account?.trial.active == true {
                Text("Subscribing during the free trial starts your paid 30-day period immediately.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            ForEach(configured.plans) { plan in
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(offerName(plan)).fontWeight(.medium)
                        Text("$\(plan.priceUSD) every \(plan.periodDays) days · \(plan.credits.formatted()) credits")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if signedIn && account?.subscription.isPaid != true {
                        Button("Subscribe…") { openSubscription(plan.id) }
                    }
                }
            }
        }
        if signedIn, let pack = configured.creditPacks.first(where: { $0.id == "credits-1500" }) {
            Divider()
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Prepaid credits").fontWeight(.medium)
                    Text("$\(pack.priceUSD) for \(pack.credits.formatted()) credits. They carry across renewals or cancellation and never auto-top-up.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Button("Buy credits…") { openCredits(pack.id) }
            }
        }
    }

    @ViewBuilder private func periodDetails(_ account: ManagedAIAccount) -> some View {
        if account.trial.active, let end = date(account.trial.endsAt) {
            LabeledContent("Free trial ends", value: end.formatted(date: .abbreviated, time: .omitted))
        } else if hasManageableSubscription(account), let start = date(account.usage.periodStart), let end = date(account.subscription.periodEnd ?? account.usage.resetsAt) {
            LabeledContent("Current period", value: "\(start.formatted(date: .abbreviated, time: .omitted)) – \(end.formatted(date: .abbreviated, time: .omitted))")
        } else if !hasManageableSubscription(account), !account.trial.active, let end = date(account.trial.endsAt) {
            LabeledContent("Free trial ended", value: end.formatted(date: .abbreviated, time: .omitted))
        } else if let end = date(account.subscription.periodEnd) {
            LabeledContent("Current period ends", value: end.formatted(date: .abbreviated, time: .omitted))
        } else if account.usage.limit > 0, let reset = date(account.usage.resetsAt) {
            LabeledContent("Included credits reset", value: reset.formatted(date: .abbreviated, time: .omitted))
        }
    }

    @MainActor private func load() async {
        guard ManagedAIConfiguration.serviceURL != nil else { return }
        if let configured = try? await ManagedAIClient.shared.offers() { offers = configured }
        guard signedIn else { return }
        do { account = try await ManagedAIClient.shared.account() }
        catch { status = error.localizedDescription }
    }

    private func perform(_ operation: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true; status = ""
        Task { @MainActor in
            defer { busy = false }
            do { try await operation() } catch { status = error.localizedDescription }
        }
    }

    private func openSubscription(_ plan: String) {
        perform {
            let url = try await ManagedAIClient.shared.subscriptionCheckoutURL(plan: plan)
            openURL(url)
            status = "Finish subscribing in your browser, then return here and select Refresh."
        }
    }

    private func openCredits(_ pack: String) {
        perform {
            let url = try await ManagedAIClient.shared.creditCheckoutURL(pack: pack)
            openURL(url)
            status = "Finish buying credits in your browser, then return here and select Refresh."
        }
    }

    private func openPortal() {
        perform {
            let url = try await ManagedAIClient.shared.billingPortalURL()
            openURL(url)
            status = "Finish managing your subscription in your browser, then return here and select Refresh."
        }
    }

    private func date(_ value: String?) -> Date? {
        guard let value else { return nil }
        if let date = ISO8601DateFormatter().date(from: value) { return date }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: value)
    }

    private func isBetaAccess(_ account: ManagedAIAccount) -> Bool {
        let configured = account.offers ?? offers
        return account.subscription.plan == "trial" && configured.plans.isEmpty && account.usage.limit >= 10_000
    }

    private func planLabel(_ account: ManagedAIAccount) -> String {
        if isBetaAccess(account) {
            return account.trial.active ? "Pica Beta (Pro access)" : "Beta period ended"
        }
        switch account.subscription.plan {
        case "trial": return account.trial.active ? "Free trial" : "Trial ended"
        case "plus": return "Pica Plus"
        case "pro": return "Pica Pro"
        default: return subscriptionLabel(account.subscription.status)
        }
    }

    private func hasManageableSubscription(_ account: ManagedAIAccount) -> Bool {
        guard account.subscription.plan != "trial" else { return false }
        return account.subscription.isPaid
            || ["active", "trialing", "past_due", "incomplete", "unpaid", "paused"].contains(account.subscription.status)
    }

    private func offerName(_ plan: ManagedAIOffers.Plan) -> String {
        switch plan.id {
        case "plus": return "Pica Plus"
        case "pro": return "Pica Pro"
        default: return plan.name
        }
    }

    private func subscriptionLabel(_ value: String) -> String {
        switch value {
        case "active": return "Active"
        case "trialing": return "Free trial"
        case "past_due": return "Payment needed"
        case "canceled": return "Canceled"
        case "incomplete", "incomplete_expired": return "Payment incomplete"
        case "unpaid": return "Unpaid"
        case "paused": return "Paused"
        default: return "No paid plan"
        }
    }
}
