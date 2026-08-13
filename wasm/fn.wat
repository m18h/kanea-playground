(module
  (memory (export "memory") 2)

  ;; bump allocator heap pointer (no data segment, so low memory is free)
  (global $heap (mut i32) (i32.const 1024))

  (func (export "alloc") (param $size i32) (result i32)
    (local $ptr i32)
    (local.set $ptr (global.get $heap))
    (global.set $heap (i32.add (global.get $heap) (local.get $size)))
    (local.get $ptr)
  )

  (func (export "fib") (param $n i64) (result i64)
    (local $a i64) (local $b i64) (local $t i64) (local $i i64)
    (local.set $b (i64.const 1))
    (block $done
      (loop $loop
        (br_if $done (i64.ge_s (local.get $i) (local.get $n)))
        (local.set $t (i64.add (local.get $a) (local.get $b)))
        (local.set $a (local.get $b))
        (local.set $b (local.get $t))
        (local.set $i (i64.add (local.get $i) (i64.const 1)))
        (br $loop)
      )
    )
    (local.get $a)
  )

  (func (export "busy") (param $iters i32) (result i32)
    (local $x i32) (local $i i32)
    (local.set $x (i32.const -1640531527)) ;; 0x9E3779B9
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $i) (local.get $iters)))
        (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 13))))
        (local.set $x (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 17))))
        (local.set $x (i32.xor (local.get $x) (i32.shl (local.get $x) (i32.const 5))))
        (local.set $x (i32.add (local.get $x) (local.get $i)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $x)
  )

  (func (export "fnv1a") (param $ptr i32) (param $len i32) (result i32)
    (local $h i32) (local $i i32)
    (local.set $h (i32.const -2128831035)) ;; 0x811C9DC5 offset basis
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $i) (local.get $len)))
        (local.set $h (i32.xor (local.get $h)
          (i32.load8_u (i32.add (local.get $ptr) (local.get $i)))))
        (local.set $h (i32.mul (local.get $h) (i32.const 16777619))) ;; 0x01000193 prime
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $h)
  )
)
