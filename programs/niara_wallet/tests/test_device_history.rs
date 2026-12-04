//! Device history (spec §7): ["device_history", wallet], appended by every AddPasskey and
//! RemovePasskey with the chain clock, so a record a device signed before its removal stays
//! verifiable, however it was removed. Grows with realloc (the payer pays) up to
//! MAX_DEVICE_HISTORY entries, the oldest removed devices dropped first.
mod common;

use anchor_lang::{prelude::Pubkey, AccountDeserialize};
use common::*;
use niara_wallet::{error::WalletError, DeviceHistory, DeviceRecord, WalletAction, MAX_DEVICE_HISTORY};
use solana_signer::Signer;

struct Fixture {
    env: Env,
    wallet: Pubkey,
}

/// A wallet with one device, A (returned on its own so tests can lend it while `f` is borrowed).
fn fixture() -> (Fixture, TestPasskey) {
    let mut env = Env::new();
    let a = TestPasskey::new("device A");
    let wallet = env.create_wallet(&a);
    (Fixture { env, wallet }, a)
}

impl Fixture {
    fn add(&mut self, by: &TestPasskey, k: &TestPasskey) -> litesvm::types::TransactionResult {
        let wallet = self.wallet;
        self.env.exec(by, &wallet, WalletAction::AddPasskey { passkey: k.record() }, vec![])
    }

    fn remove(&mut self, by: &TestPasskey, k: &TestPasskey) -> litesvm::types::TransactionResult {
        let wallet = self.wallet;
        self.env.exec(by, &wallet, WalletAction::RemovePasskey { pubkey: k.pubkey }, vec![])
    }

    fn history(&self) -> Option<DeviceHistory> {
        let acc = self.env.svm.get_account(&device_history_pda(&self.wallet))?;
        if acc.data.is_empty() {
            return None;
        }
        Some(DeviceHistory::try_deserialize(&mut acc.data.as_slice()).unwrap())
    }

    fn size(&self) -> usize {
        self.env.svm.get_account(&device_history_pda(&self.wallet)).map_or(0, |a| a.data.len())
    }
}

fn rec(k: &TestPasskey, added_at: i64, removed_at: i64) -> DeviceRecord {
    DeviceRecord { pubkey: k.pubkey, added_at, removed_at }
}

#[test]
fn created_on_the_first_change_seeded_with_the_devices_on_the_wallet() {
    let (mut f, a) = fixture();
    assert!(f.history().is_none(), "create_wallet does not create it");
    f.env.set_time(1_900_000_000);
    let b = TestPasskey::new("device B");
    let relayer = f.env.relayer.pubkey();
    let before = f.env.lamports(&relayer);
    assert_ok(f.add(&a, &b));
    let h = f.history().unwrap();
    assert_eq!(h.version, 1);
    assert_eq!(h.wallet, f.wallet);
    assert_eq!(h.devices, vec![rec(&a, 0, 0), rec(&b, 1_900_000_000, 0)], "A: on the wallet before the history (time unknown)");
    assert_eq!(f.size(), DeviceHistory::space(2));
    // The relayer (payer) paid the rent, plus the fee.
    let rent = f.env.lamports(&device_history_pda(&f.wallet));
    let after = f.env.lamports(&relayer);
    assert!(before - after >= rent && before - after <= rent + 20_000, "spent {} rent {rent}", before - after);
}

#[test]
fn removal_sets_removed_at_with_the_chain_clock_and_grows_by_realloc() {
    let (mut f, a) = fixture();
    let b = TestPasskey::new("device B");
    let c = TestPasskey::new("device C");
    f.env.set_time(1_900_000_000);
    assert_ok(f.add(&a, &b));
    f.env.set_time(1_900_000_100);
    assert_ok(f.add(&a, &c));
    assert_eq!(f.size(), DeviceHistory::space(3));
    let rent3 = f.env.lamports(&device_history_pda(&f.wallet));
    // Removed by device C, not by A: whoever removes it, the time is on-chain.
    f.env.set_time(1_900_000_500);
    assert_ok(f.remove(&c, &b));
    let h = f.history().unwrap();
    assert_eq!(
        h.devices,
        vec![rec(&a, 0, 0), rec(&b, 1_900_000_000, 1_900_000_500), rec(&c, 1_900_000_100, 0)]
    );
    assert_eq!(f.size(), DeviceHistory::space(3), "a removal updates its entry: no growth");
    assert_eq!(f.env.lamports(&device_history_pda(&f.wallet)), rent3);
    // Re-added later: a new entry; the gap stays uncovered.
    f.env.set_time(1_900_001_000);
    assert_ok(f.add(&a, &b));
    let h = f.history().unwrap();
    assert_eq!(h.devices.len(), 4);
    assert_eq!(h.devices[3], rec(&b, 1_900_001_000, 0));
    assert_eq!(f.size(), DeviceHistory::space(4));
    assert!(f.env.lamports(&device_history_pda(&f.wallet)) > rent3, "the payer topped up the rent");
}

#[test]
fn the_reader_rule_refuses_a_record_claiming_a_time_after_the_removal() {
    let (mut f, a) = fixture();
    let b = TestPasskey::new("device B");
    f.env.set_time(1_900_000_000);
    assert_ok(f.add(&a, &b));
    f.env.set_time(1_900_000_500);
    assert_ok(f.remove(&a, &b));
    f.env.set_time(1_900_001_000);
    assert_ok(f.add(&a, &b));
    let h = f.history().unwrap();
    // While on the wallet: verifies.
    assert!(h.was_device_at(&b.pubkey, 1_900_000_000));
    assert!(h.was_device_at(&b.pubkey, 1_900_000_499));
    // Back-dated: before it was added.
    assert!(!h.was_device_at(&b.pubkey, 1_899_999_999));
    // At or after the removal, before it came back: refused.
    assert!(!h.was_device_at(&b.pubkey, 1_900_000_500));
    assert!(!h.was_device_at(&b.pubkey, 1_900_000_999));
    // Back on the wallet.
    assert!(h.was_device_at(&b.pubkey, 1_900_001_000));
    // A: on the wallet since before the history.
    assert!(h.was_device_at(&a.pubkey, 1));
    // Never a device.
    assert!(!h.was_device_at(&TestPasskey::new("never").pubkey, 1_900_000_000));
}

#[test]
fn bounded_oldest_removed_entries_dropped_first() {
    let (mut f, a) = fixture();
    let b = TestPasskey::new("device B");
    let mut t = 1_900_000_000;
    // A (seeded) + one entry per add; each removal closes the last one.
    let mut cycles = 0;
    while f.history().map_or(1, |h| h.devices.len()) < MAX_DEVICE_HISTORY {
        f.env.set_time(t);
        assert_ok(f.add(&a, &b));
        f.env.set_time(t + 10);
        assert_ok(f.remove(&a, &b));
        t += 100;
        cycles += 1;
    }
    assert_eq!(f.size(), DeviceHistory::space(MAX_DEVICE_HISTORY));
    assert_eq!(f.size(), 3_182, "documented size cap");
    let first = f.history().unwrap().devices[1];
    assert_eq!(first, rec(&b, 1_900_000_000, 1_900_000_010));
    // One more add: the oldest removed entry goes, the size stays.
    f.env.set_time(t);
    assert_ok(f.add(&a, &b));
    let h = f.history().unwrap();
    assert_eq!(h.devices.len(), MAX_DEVICE_HISTORY);
    assert_eq!(f.size(), DeviceHistory::space(MAX_DEVICE_HISTORY));
    assert_eq!(h.devices[0], rec(&a, 0, 0), "current devices are never dropped");
    assert_eq!(h.devices[1], rec(&b, 1_900_000_100, 1_900_000_110), "the oldest removed entry was dropped");
    assert_eq!(*h.devices.last().unwrap(), rec(&b, t, 0));
    assert!(cycles >= MAX_DEVICE_HISTORY - 1);
}

#[test]
fn the_account_is_checked() {
    let (mut f, a) = fixture();
    let b = TestPasskey::new("device B");
    let wallet = f.wallet;
    let add = WalletAction::AddPasskey { passkey: b.record() };
    // Missing.
    let s = f.env.sign_execute(&a, &wallet, &add, vec![], &Opts::default());
    let mut execute = s.execute;
    execute.accounts.pop();
    assert_wallet_err(f.env.relay(&[s.precompile, execute]), WalletError::InvalidActionAccount);
    // Another address, or another wallet's history.
    assert_wallet_err(f.env.exec(&a, &wallet, add.clone(), vec![w(Pubkey::new_unique())]), WalletError::InvalidActionAccount);
    let other_pk = TestPasskey::new("other wallet");
    let other = f.env.create_wallet(&other_pk);
    assert_wallet_err(
        f.env.exec(&a, &wallet, add.clone(), vec![w(device_history_pda(&other))]),
        WalletError::InvalidActionAccount,
    );
    // Read-only.
    assert_wallet_err(
        f.env.exec(&a, &wallet, add.clone(), vec![r(device_history_pda(&wallet))]),
        WalletError::InvalidActionAccount,
    );
    // Removing works with the same account rules.
    assert_ok(f.env.exec(&a, &wallet, add, vec![w(device_history_pda(&wallet))]));
    assert_wallet_err(
        f.env.exec(&a, &wallet, WalletAction::RemovePasskey { pubkey: b.pubkey }, vec![w(Pubkey::new_unique())]),
        WalletError::InvalidActionAccount,
    );
    assert_eq!(f.env.wallet(&wallet).passkeys.len(), 2, "nothing changed on a refusal");
}

#[test]
fn a_legacy_wallet_gets_its_history_too() {
    let (mut f, a) = fixture();
    let wallet = f.wallet;
    f.env.make_legacy(&wallet, 0);
    let b = TestPasskey::new("device B");
    f.env.set_time(1_900_000_000);
    assert_ok(f.add(&a, &b));
    assert_eq!(f.history().unwrap().devices, vec![rec(&a, 0, 0), rec(&b, 1_900_000_000, 0)]);
}
