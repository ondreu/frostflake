# Mathematics

Inline math: $a^2+b^2=c^2$.

$$
\sum_{i=1}^{n} i = \frac{n(n+1)}{2}
$$

| Sample | Count |
| --- | ---: |
| Ice | 12 |
| Snow | 8 |
| Total | 20 |

The same counts in a CSV block, where formulas work:

```csv
Sample,Count
Ice,12
Snow,8
Total,=SUM(B2:B3)
```

```rust
fn square(x: i32) -> i32 { x * x }
```
