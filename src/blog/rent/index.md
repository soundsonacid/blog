---
title: Rent
date: 2026-07-07
---

Someone came to me today with a weird program error in simulation, where an account was throwing `InsufficientFundsForRent` despite being properly funded.  After a few minutes looking through their test output, I remembered a bug that I found in a [very commonly used test harness](https://github.com/anza-xyz/mollusk) a few months ago that caused the same problem.  Turns out that they were using an older-ish version of an [alternative test harness](https://github.com/LiteSVM/litesvm) which _also_ had this bug!

What happened here? How did we find this? And..

## what is rent anyway?

In Solana, we have this thing called "rent".  Basically, when you want to store some state on the blockchain, you have to create an "account" to store it, and you pay _rent_ because storage isn't free. There's been a bunch of changes over the years to how rent works which aren't really relevant here except for [SIMD-194](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0194-deprecate-rent-exemption-threshold.md).

The Solana runtime stores the current rent parameters in the Rent "sysvar". [^1]

[^1]: [Sysvars](https://docs.anza.xyz/runtime/sysvars) are accounts which hold various ground truths about the cluster, such as the current slot, recent blockhashes, and the last slot at which the cluster restarted.

## simd-194

Before SIMD-194's activation, the Rent sysvar looked like this:

```rust
pub struct Rent {
    pub lamports_per_byte_year: u64,
    pub exemption_threshold: f64,
    pub burn_percent: u8,
}
```

SIMD-194 changes the rent semantics by:
- Deprecating the use of the `exemption_threshold` field
- Halfing `exemption_threshold` from 2.0 to 1.0
- Renaming `lamports_per_byte_year` to `lamports_per_byte`
- Doubling `lamports_per_byte` from 3,480 to 6,960

The stated goal of 194 is to replace all `f64` math for rent calculations in official SDKs with `u64` math, which reduces the compute unit consumption on functions like `Rent::minimum_balance` from 256 CUs to 8. [^2] Given that [SIMD-84](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0084-disable-rent-fees-collection.md) disabled rent collection years ago, this change makes a lot of sense.

[^2]: A "compute unit" is a measure of how expensive it is for a validator to execute a transaction.  Generally, 1 sBPF instruction == 1 CU.

194 activated on [March 17th](https://discord.com/channels/428295358100013066/1483498477278203904/1483530546372935741) on Solana mainnet.

```rust
// Post SIMD-194 rent layout
pub struct Rent {
    pub lamports_per_byte: u64,
    #[deprecated(since = "2.X.X", note = "Use only `lamports_per_byte`
instead")]
    pub exemption_threshold: f64,
    pub burn_percent: u8,
}
```

## program frameworks & test harnesses

If you're writing a Solana program, you're probably using a framework of some type. These abstract away things like manually deserializing accounts & instruction data from the input data pointer which usually don't really matter.  The important thing here is that they also usually provide wrappers for dealing with sysvars, since they're standardized across the cluster.  You call `Rent::get()`, it makes the `sol_get_sysvar` syscall, and voilà: you have a `Rent` that you can do some stuff with.

The _value_ of the sysvar returned by `sol_get_sysvar` is set by the program's runtime environment.  In a test environment, the sysvars are set by the test harness when it constructs the runtime that your programs will be simulated against.  There's no builtin mechanism for making sure that the value set for a given sysvar is realistic or meaningful at all, so you (or the test harness) can set them to whatever you want.

## CreateAccount::with_minimum_balance

[Pinocchio](https://github.com/anza-xyz/pinocchio) is a very popular framework for writing performant Solana programs.

Pinocchio's `CreateAccount::with_minimum_balance` is a nice helper for creating a new account of a given size & funding it with the minimum amount of lamports required for rent exemption.  This function basically invokes the system program to initialize a new account, and importantly, ask the Rent sysvar what the "minimum balance for rent exemption" is for an account of this size.

The way it asks that is `Rent::try_minimum_balance`, which calls `Rent::minimum_balance_unchecked`.

```rust
// pinocchio 0.11.1
#[inline(always)]
pub fn minimum_balance_unchecked(&self, data_len: usize) -> u64 {
    (ACCOUNT_STORAGE_OVERHEAD /* 128 */ + data_len as u64) * self.lamports_per_byte
}
```

The _implicit assumption_ that's made here is that the `exemption_threshold` on the Rent sysvar is 1.0.  Someone took the easy way out of avoiding floating-point math in program SDKs and didn't bother to check what the `exemption_threshold` actually _was_ before deciding how many lamports to fund this account with.

## sysvar mismatches

So what happens if the test harness provides the pre-194 rent layout with `lamports_per_byte_year` as 3,480 and `exemption_threshold` as 2.0 to the runtime, and we try to create a token account, which is 165 bytes?

Pinocchio's `Rent::try_minimum_balance` will return `(128 + 165) * 3_480`, so the new account will be funded with 1,019,640 lamports.

The [token program's handler](https://github.com/solana-program/token/blob/main/program/src/processor.rs#L83) for the `InitializeAccount3` instruction checks whether or not the to-be-initialized account is _rent-exempt_, that is, its lamports balance meets or exceeds the minimum cost for this account to stay around.  This value is determined by the Rent sysvar's parameters.  To figure this out, it calls `solana_rent::Rent::is_exempt`, which similarly to `pinocchio::sysvar::Rent` [^3] calls its implementation of `minimum_balance_unchecked`.

[^3]: `solana_rent::Rent` is a [_distinct type_](https://github.com/anza-xyz/solana-sdk/blob/master/rent/src/lib.rs#L28) from `pinocchio::sysvars::Rent`.

What does `solana_rent::Rent::minimum_balance_unchecked`  do?

```rust
#[inline(always)]
pub fn minimum_balance_unchecked(&self, data_len: usize) -> u64 {
    let bytes = data_len as u64;

    // There are two cases where it is possible to avoid floating-point
    // operations:
    //
    //   1)  exemption threshold is `1.0` (the SIMD-0194 default)
    //   2)  exemption threshold is `2.0` (the current default)
    //
    // In all other cases, perform the full calculation using floating-point
    // operations. Note that on BPF targets, floating-point operations are
    // not supported, so panic in that case.
    #[allow(deprecated)]
    if self.exemption_threshold == SIMD0194_EXEMPTION_THRESHOLD {
        (ACCOUNT_STORAGE_OVERHEAD + bytes) * self.lamports_per_byte
    } else if self.exemption_threshold == CURRENT_EXEMPTION_THRESHOLD {
        2 * (ACCOUNT_STORAGE_OVERHEAD + bytes) * self.lamports_per_byte
    } else {
        #[cfg(not(target_arch = "bpf"))]
        {
            (((ACCOUNT_STORAGE_OVERHEAD + bytes) * self.lamports_per_byte) as f64
                * f64::from_le_bytes(self.exemption_threshold)) as u64
        }
        #[cfg(target_arch = "bpf")]
        panic!("Floating-point operations are not supported on BPF targets");
    }
}
```

Oh! This is _clearly_ not what our pinocchio calculation did.  Whoever wrote this code decided wisely against assuming that all consumers forever will use the post-194 layout.  You can see that this handler is also perfectly capable of processing _any_ arbitrary `f64` value for `exemption_threshold`.  This is certainly a better design, even if everyone is _supposed_ to be using the post-194 layout.

Unfortunately, the implementation drift in `minimum_balance_unchecked` causes a bit of a problem for our test environment.

Specifically, if the provided Rent sysvar's exemption threshold is `CURRENT_EXEMPTION_THRESHOLD` (1.0), the calculation here will be `2 * (128 + 165) * 3_480`.  The savvy reader may notice that this is twice as much as we initialized it to, and so our transaction will [fail](https://github.com/solana-program/token/blob/main/program/src/processor.rs#L109) with `TokenError::NotRentExempt`.

Fundamentally, the problem here is that while pinocchio's interface assumed the post-194 rent layout, the test harness initialized the runtime environment with the pre-194 rent layout. The token program didn't care either way, as long as the account was rent-exempt. [^4]

There's a couple obvious ways to fix this:

[^4]: In my opinion, this is the best way to handle this.

- Have `CreateAccount::with_minimum_balance` handle both rent layouts the same way `solana_rent::Rent` does.
- Make the test harness provide the post-194 rent layout to adapt for upcoming mainnet changes.

So how was this _actually_ fixed?

## program frameworks & test harnesses, part 2

When I found this, I was using `pinocchio-system` v0.6.0.  Sometime between v0.5.0 and v0.6.0, [this PR](https://github.com/anza-xyz/pinocchio/commit/009301423f920fd105bd32a25560d127b6f0bf4f) was merged, which switched the `minimum_balance_unchecked` semantics to assume a post-194 layout.  Funny enough, v0.5.0's `minimum_balance_unchecked` actually _did_ handle both layouts correctly.

Either way, this change generally shouldn't have been a problem.  `pinocchio-system` v0.6.0 released on April 8th, 22 days after 194 activated on mainnet.  One third-party harness, LiteSVM, [adapted to the new layout](https://github.com/LiteSVM/litesvm/pull/307) in v0.11.0 3 days post-activation.

Pinocchio is primarily maintained by [Anza](https://github.com/anza-xyz).  Anza is the core dev team behind the Agave validator client, and among other things, the Mollusk test framework.

Mollusk did not switch rent layout until [May 26th](https://github.com/anza-xyz/mollusk/pull/257).  This means that if you upgraded to `pinocchio-system` v0.6.0 anytime before May 26th and used Mollusk to drive your program test suite, you probably saw some bizarre `InsufficientFundsForRent` errors caused by this bug.  This is a **70 day gap** between when Anza endorsed the SIMD-194 feature activation on mainnet and when they updated their program test framework.

## conclusion

Weird little bugs like this are not uncommon in Solana.  They probably happen at a much higher rate than in other types of programming.  This is extremely frustrating devex.  We've just seen that using two very popular crates, maintained by the same team, could have forced you fighting a very sneaky implementation drift bug in an oft-forgotten part of the protocol.

Solana devs typically call stuff like this "chewing glass".  I don't really enjoy the taste of glass because it's very similar to blood.

#### example repo
If you want to see this bug in action, [this repo](https://github.com/soundsonacid/rent) shows what happens on `pinocchio-system` v0.6.0 when simulated against a couple different versions of LiteSVM & Mollusk.