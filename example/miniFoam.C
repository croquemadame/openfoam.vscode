#include "field.H"
int main()
{
    #include "setup.H"
    for (int step = 0; step < 2; ++step)
    {
        #include "UEqn.H"
        #include "pEqn.H"
    }
    return p == 5 ? 0 : 1;
}
