---
title: Notes on SVM
date: 2026-12-19
---


With all the recent or upcoming SVM changes, and the experiences I've had writing various programs / doing VM research over the last few months, I felt compelled to write something about it.  This post is not really structured in any sort of cohesive manner and is moreso a collection of thoughts about the stuff I've been involved with.

## parrot

The disparity between Agave's interpreter codegen & JIT codegen introduces some security concerns. To compensate for this, 100% of Agave transaction executions are JITed, and for cold programs the runtime blocks on compilation before beginning execution.

The new Parrot backend [^1], a copy-and-patch combined interpreter/JIT, resolves that by using a jump table keyed by unique `(op, dst, src)` combinations to get identical x86 codegen for both interpreted & JITed programs. Being able to fall back to interpreted on cache miss makes JIT compile times not super relevant since they can just be built async and then picked up when they're done. Agave also flushes the program cache on epoch boundary and forces recompile of all programs. Given that the top 20 programs are something like 80% of mainnet traffic, after Parrot is recommended in like ~5.2, there's no reason to preemptively recompile. We can just clear program cache & on miss fall back to interpreted, JIT async, and pick it up next time. I am convinced that post-Parrot, JIT compilation times are a total meme and delaying JIT for better codegen is a worthwhile tradeoff.

[^1]: In experimenting with Parrot about a month ago, I found a couple [regressions](https://github.com/soundsonacid/seashell/blob/frank/parrot/PARROT_DIAGNOSTICS.md) (Claude-authored report) with pretty easy fixes in both the JIT and interpreter.

I don't think Parrot is or should be the end state of the JIT. [Cavey](https://x.com/cavemanloverboy) and I experimented with a [tiered optimization approach](https://github.com/soundsonacid/sbpf/tree/aviary/0.32) inspired by V8 [^2] and saw some pretty incredible results. With like 12 hours & Gemini Neon we stood this up on a mainnet Agave RPC and saw a ~3x improvement over current Parrot & a ~1.6x improvement over some very neat Parrot [optimizations](https://github.com/cavemanloverboy/sbpf/commits/parrot-opt/) that he did. The approach for Aviary, similar to V8, is to further optimize hot programs & hot instructions.

- Parrot, the first tier, is the standard copy-and-patch JIT developed by Anza but with Cavey's optimizations. This is Aviary's analog to Sparkplug.
- Condor (the Maglev-ish middle tier) lifts hot program ELFs from sBPF to LLVM IR, recovers the CFG, and compiles natively to x86 with real SSA register allocation and stack promotion.
- Peregrine (the TurboFan tier) uses runtime profile data to compile -O3 specialized clones for a program's dominant instruction and account-memory layouts, folding away MMU/bounds checks and inlining hot paths.

There's an in-depth microarchitecture report on Aviary's performance gains [here](https://github.com/soundsonacid/sbpf/blob/aviary/0.32/study/MICROARCHITECTURE_STUDY.md). I'd like to see one of the client teams pick up this work and integrate a similar approach into their JIT. I think it's entirely possible we could reach ~1ns/CU on mainnet in the next 6 months and allow for huge increases (maybe uncapping) in transaction & block CU limits.

[^2]: [V8](https://github.com/v8/v8) is Chromium's Javascript engine.

## bytecode & isa

### simd-0500

One of the biggest mainnet changes recently is [SIMD-0500](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0500-disable-deployment-of-sbpf-v0-v1-v2.md) activation. Deprecating v0-v2 makes a lot of sense from a security perspective & also enables compatibiliy with upstream tooling but has some deleterious effects on program performance. The loss of v2's PQR instructions, specifically `uhmul` & `shmul`, forces 128-bit multiplication to go through the 43-instruction `__multi3` libcall. A few programs that were heavy consumers of these instructions saw some annoying performance hits:

| program | cu before p50 | cu after p50 | delta |
|---|---:|---:|---:|
| 7PMA…chqN | 10,445 | 11,357 | +912 (+8.7%) |
| GLCN…sfwy | 14,642 | 15,954 | +1,312 (+9.0%) |
| JET9…gQ6a | 21,281 | 25,094 | +3,813 (+17.9%) |
| Gze1…Bi1P | 5,305 | 5,666 | +361 (+6.8%) |

But this is very few programs so it didn't really have an impact on broader mainnet perf.

### simd-0645

Thankfully everyone kinda understands that 128-bit mul perf is a big problem. [SIMD-0645](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0645-svm-jit-intrinsics.md) introduces support for [JIT intrinsics](https://blueshift.gg/research/accelerating-svm-with-jit-intrinsics), initially `sol_multi3` to fix 128-bit mul. This is a pretty great win but still leaves a lot on the table, leading to..

### simd-0714

The holy grail of ISA improvements is obviously introducing native SIMD support. There's been [a lot](https://github.com/solana-foundation/solana-improvement-documents/discussions/708) of [discussion](https://github.com/solana-foundation/solana-improvement-documents/pull/714) in the last few months on how to do this "correctly". I was originally in favor of the `CALL_IMM src=2` approach for simplicity & implementation speed, but I'm now strongly partial to [Dean's](https://x.com/deanmlittle) `.text.vec` research.

My one reservation with `.text.vec` is the fixed 16-byte instruction layout. None of the suggested opcodes here actually use exactly 16 bytes, and the only two that do use 16 bytes (`vmontmul`, `vflin`) are `lddw`-style split between multiple instructions. Including an 2-byte `len` prefix on the layout preceding the opcode would allow for much more efficient use of program data space, and make the introduction of potentially much more sophisticated intrinsics in the future a lot less painful. This is predicated on the assumption that vector intrinsics probably won't go live until after Parrot, so the JIT perf hit from de-parallelizing codegen is pretty much irrelevant.

There's been some support for allowing x86 or RISC-V to be deployed natively instead of sBPF. This would be cool but probably wouldn't ship for 2 years. Even if we were to ship this in a reasonable amount of time, we'd either have to maintain multiple VMs or phase out _all_ sBPF programs (and still maintain two VMs during the transition!).

That being said, I think there's an interesting case to be made for allowing LLVM IR, or a similarly expressive format, to be deployed natively. JIT codegen should be purely an implementation detail, all that really matters is that execution results & CU consumption match. A JIT operating on the original LLVM IR can get basically optimal codegen in whatever underlying ISA they want to target while an otherwise identical JIT that has to lift from sBPF to IR first loses a lot of the original expressiveness. The problem with allowing this is that metering / execution results have to be deterministic and LLVM IR is liable to change a fair amount between versions. WASM is a reasonable-ish alternative in this respect because it has much better portability semantics, several independent optimizing compiler implementations, and supports a wide range of target architectures. The drawback of WASM is that SIMD is restricted to 128-bit registers & it doesn't have support for calling hardware-specific target features (e.g. `llvm.x86.avx512.*`) directly so codegen is generally worse. It's possible that neither LLVM IR nor WASM are the Correct Solution here but being able to compile to x86 (or any target) natively is obviously going to be superior to sBPF transpilation.

## toolchain

Over the last few months I've been writing a lot of programs. In doing so, I've found [quite](https://github.com/soundsonacid/sort-repro) [a](https://github.com/soundsonacid/alloc-repro) [few](https://github.com/soundsonacid/reloc-repro) [issues](https://github.com/soundsonacid/sbpfv3-repro) in `cargo-build-sbf`.

I don't think anyone should be using this toolchain anymore. Now that the ISA is compatible with upstream tooling, there's no reason to use a forked toolchain.

Blueshift's [`cargo-build-sbpf`](https://github.com/blueshift-gg/cargo-build-sbpf) uses nightly Rust and has very good codegen. I've helped dogfood it a bit on some fairly substantive programs and seen up to **35%** CU improvements over the Anza toolchain. It's pretty new so every once in a while there's some rough edges but [Claire](https://x.com/clairefxyz) is great and fixes them very quickly. I plan to use this toolchain for all program development going forward.

## conclusion

I don't have much else to say here. It feels like the VM is really taking some big steps forward and it's great to see people advocating for more ambitious changes. Hopefully over the next few months we'll see a lot more cool stuff if PQ doesn't get in the way.

