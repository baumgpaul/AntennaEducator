# Module 9b: Optimised Six-Element Yagi-Uda

## Theory

### More Directors, Optimised Geometry

Module 9 showed a three-element Yagi with round-number lengths and $\lambda/4$ spacing. This example takes the idea further: **four directors** instead of one, and every length and spacing **optimised numerically** for one goal at $300\ \mathrm{MHz}$ — high directivity in the $+x$ direction together with an input impedance close to $50\ \Omega$.

Two things change compared with the three-element antenna:

- Each additional director adds to the **travelling wave** along the boom: the directors are capacitive (shorter than $\lambda/2$), and their currents lead progressively in phase, so the fields add up towards $+x$. Directivity grows, but each extra director gains less than the one before.
- The spacings are **no longer equal**. The optimiser places the directors at increasing distances ($0.14$, $0.30$, $0.31$, $0.36\ \mathrm{m}$ between neighbours) and makes them progressively shorter.

### What an Optimum at One Frequency Means

All element currents depend on mutual coupling, and coupling changes with frequency. A design optimised at **one** frequency is excellent there and can be poor only a few percent away — the input impedance in particular moves quickly. Optimising for a band (several frequencies at once) gives a flatter response at the cost of peak performance.

---

## Worked Example

**Setup** at $f = 300\ \mathrm{MHz}$ ($\lambda = 1\ \mathrm{m}$), all wires along $z$ centred at $z = 0$, boom along $x$, wire radius $3.37\ \mathrm{mm}$ ($0.00337\lambda$), 21 segments per element, driven dipole with a $1\ \mathrm{mm}$ feed gap:

| Element | Length | Position |
|---|---|---|
| Reflector (parasitic rod) | $0.479\ \mathrm{m}$ | $x = -0.187\ \mathrm{m}$ |
| Driven dipole (fed) | $0.466\ \mathrm{m}$ | $x = 0$ |
| Director 1 | $0.444\ \mathrm{m}$ | $x = 0.142\ \mathrm{m}$ |
| Director 2 | $0.430\ \mathrm{m}$ | $x = 0.438\ \mathrm{m}$ |
| Director 3 | $0.427\ \mathrm{m}$ | $x = 0.750\ \mathrm{m}$ |
| Director 4 | $0.426\ \mathrm{m}$ | $x = 1.108\ \mathrm{m}$ |

Boom length $\approx 1.3\lambda$. Solved from $280$ to $320\ \mathrm{MHz}$ (9 points).

**Observe in the pre-loaded results (300 MHz):**

1. Directivity $\approx 12.7\ \mathrm{dBi}$ at $\theta = 90°, \phi = 0°$ — towards the directors ($+x$). The three-element Yagi of Module 9 reaches $\approx 8.6\ \mathrm{dBi}$.
2. $F/B \approx 11\ \mathrm{dB}$ (three elements: $\approx 10\ \mathrm{dB}$). The optimisation went for forward gain and matching, not for the best $F/B$.
3. $Z_{in} \approx 49.8 - j1.9\ \Omega$: almost perfectly matched to a $50\ \Omega$ line (VSWR $\approx 1.04$). The three-element example has $\approx 36 - j30\ \Omega$.
4. The **currents**: the directors carry more current than the driven element (Director 2 $\approx 59\ \mathrm{mA}$, driven $\approx 41\ \mathrm{mA}$ for a $1\ \mathrm{V}$ feed). The wave travels along the director row.
5. **Narrowband**: only $5\ \mathrm{MHz}$ away the match is gone — $Z_{in} \approx 24.8 - j7.7\ \Omega$ at $295\ \mathrm{MHz}$ (VSWR $\approx 2.1$) and $\approx 7.3 - j9.3\ \Omega$ at $305\ \mathrm{MHz}$ (VSWR $\approx 7$). An optimum at one frequency is not a broadband design.

---

## Your Task

1. **Compare with Module 9**: Put directivity, $F/B$, $Z_{in}$ and boom length of both Yagis side by side. How many dB does each additional element buy on average?

2. **Bandwidth**: Plot $Z_{in}$ and VSWR over the sweep (Postprocessing → Line Plot → Port Quantities). Over which frequency range is VSWR $< 2$? Do the same for the three-element Yagi.

3. **Remove directors one by one**, starting with Director 4, and solve at $300\ \mathrm{MHz}$ each time. How do directivity and $Z_{in}$ change? Why does the match get worse even though you only removed elements far from the feed?

4. **Shift the design frequency**: Scale all lengths and positions by $300/310$ to move the design to $310\ \mathrm{MHz}$ (wire radius unchanged). Do you get the same directivity and impedance there? Why not exactly?

> **Tip**: The pattern view (Postprocessing → 3D View → Directivity) should show the main lobe along $+x$, over the director row. The 2D polar cut at $\theta = 90°$ shows the front lobe at $\phi = 0°$ and the back lobe at $\phi = 180°$.
