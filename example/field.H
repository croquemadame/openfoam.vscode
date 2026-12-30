#pragma once
struct Matrix { double diagonal; };
inline double constrainHbyA(const Matrix& x) { return x.diagonal; }
