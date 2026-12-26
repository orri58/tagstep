# Dot-sourced first by everything that touches the throwaway certificate: stops unless this is Windows Sandbox.
if ($env:USERNAME -ne 'WDAGUtilityAccount') { throw 'Testzertifikate gibt es nur in der Windows-Sandbox.' }
