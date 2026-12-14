"""Independent Decimal reference arithmetic; no production module imports.

NIST SI exact k: https://www.nist.gov/pml/special-publication-330/sp-330-section-2
Keysight Te=290(F-1): https://go.keysight.com/us/en/assets/7018-02539/application-notes/5990-5800.pdf
Synthetic link gains/path/MCS and airtime policy are explicitly defined in pmp-reference-v1.json.
"""
from decimal import Decimal as D, getcontext
from pathlib import Path
import json

getcontext().prec = 50
k = D('1.380649e-23')
bandwidth = D('20000000')
def noise_dbm(temperature):
    return D(10) * (k * D(temperature) * bandwidth * 1000).log10()

noise_mw = k * D(290) * bandwidth * 1000
interference_mw = D('0.000000002')  # two -90 dBm emitters
reference = {
    'derivation': 'Python Decimal, 50 decimal digits; exact SI k, independently supplied scalar budget and synthetic airtime policy',
    'noiseDbm': float(noise_dbm(290)),
    'interferenceMw': float(interference_mw),
    'desiredRslDbm': -55,  # 20 dBm +15 dBi -100 dB +10 dBi
    'sinrDb': float(D(-55) - 10 * (noise_mw + interference_mw).log10()),
    'receiverInput264KNoiseDbm': float(noise_dbm(264)),
    'receiverInput554KNoiseDbm': float(noise_dbm(554)),
    'airtimeFractions': [0.125, 0.625],  # 10/80 then 0.75-0.125
    'throughputContributionsMbps': [10, 50],
    'aggregateThroughputMbps': 60,
}
Path(__file__).with_name('pmp-reference-v1.expected.json').write_text(json.dumps(reference, indent=2) + '\n')
